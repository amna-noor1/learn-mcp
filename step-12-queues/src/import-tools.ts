import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type Connector } from "./db";
import { chunkRows, IMPORT_BATCH_SIZE, parseOrderImportCsv } from "./import-csv";
import type { RequestTenant, TenantEnvelope } from "./tenant";
import { tenantEnvelope } from "./tenant";
import { takeWriteSlot } from "./user-state";

export const ORDER_IMPORTS_QUEUE = "learn-mcp-step-12-order-imports";
export const ORDER_IMPORTS_DLQ = "learn-mcp-step-12-order-imports-dlq";

const writerRoles = new Set(["owner", "admin", "member"]);

export type ImportCsvRow = {
  rowNumber: number;
  customer_name: string;
  order_date: string;
  product_name: string;
  quantity: string;
};

export type ImportMessage = {
  kind: "batch";
  envelope: TenantEnvelope;
  importId: string;
  rows: ImportCsvRow[];
};

export type ImportEnv = {
  ORDER_IMPORTS: { send(body: ImportMessage): Promise<void> };
  USER_STATE: Parameters<typeof takeWriteSlot>[0]["USER_STATE"];
};

const ok = (text: string, structured: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text }],
  structuredContent: structured,
});

const fail = (text: string, structured?: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text }],
  structuredContent: structured ?? { error: text },
  isError: true as const,
});

function limited(message: string, retryAfterSeconds: number) {
  return fail(message, { error: message, retry_after_seconds: retryAfterSeconds, limit: 20 });
}

export async function readImportStatus(
  who: RequestTenant,
  importId: string,
  open?: Connector,
): Promise<ReturnType<typeof ok> | ReturnType<typeof fail>> {
  if (!/^[a-f0-9]{32}$/.test(importId)) return fail("Import was not found.");
  const summary = await forTenant(who.connectionString, who.orgId, async (db) => {
    const head = await db.query(
      `select status, total_rows, rows_done, rows_failed, refused_reason, finished_at
       from sales.imports
       where org_id = $1 and import_id = $2`,
      [who.orgId, importId],
    );
    if (head.rows.length === 0) return null;
    const row = head.rows[0];
    const failures = await db.query(
      `select row_number, reason
       from sales.import_rows
       where org_id = $1 and import_id = $2 and status = 'failed'
       order by row_number
       limit 25`,
      [who.orgId, importId],
    );
    const failedTotal = Number(row.rows_failed);
    const sample = failures.rows.map((item) => ({
      row_number: Number(item.row_number),
      reason: String(item.reason ?? ""),
    }));
    return {
      import_id: importId,
      status: String(row.status),
      total_rows: Number(row.total_rows),
      rows_done: Number(row.rows_done),
      rows_failed: failedTotal,
      refused_reason: row.refused_reason ? String(row.refused_reason) : null,
      finished: row.finished_at != null,
      failed_rows_sample: sample,
      failed_rows_truncated: failedTotal > sample.length,
    };
  }, open);
  if (!summary) return fail("Import was not found.");
  const finished = summary.finished || summary.status === "refused";
  const listed = summary.failed_rows_sample
    .map((item) => `row ${item.row_number}: ${item.reason}`)
    .join("; ");
  const hidden = summary.rows_failed - summary.failed_rows_sample.length;
  const failNote = listed
    ? ` Failed rows: ${listed}.${hidden > 0 ? ` And ${hidden} more failed rows.` : ""}`
    : "";
  const text = `Import ${importId}: ${summary.rows_done} done, ${summary.rows_failed} failed, of ${summary.total_rows} rows.${summary.refused_reason ? ` Refused: ${summary.refused_reason}.` : ""}${finished ? " Finished." : " Not finished."}${failNote}`;
  return ok(text, { ...summary, finished });
}

export async function startBulkImport(
  env: ImportEnv,
  who: RequestTenant,
  csvText: string,
  open?: Connector,
): Promise<ReturnType<typeof ok> | ReturnType<typeof fail>> {
  const slot = await takeWriteSlot(env, who);
  if (!slot.ok) return limited(slot.message, slot.retryAfterSeconds);
  if (!writerRoles.has(who.role)) return fail("You cannot import orders for this company.");

  const parsed = parseOrderImportCsv(csvText);
  if (!parsed.ok) return fail(parsed.error);

  const importId = crypto.randomUUID().replace(/-/g, "");
  const envelope = tenantEnvelope(who, who.requestId);

  await forTenant(who.connectionString, who.orgId, async (db) => {
    await db.query(
      `insert into sales.imports (org_id, import_id, user_id, status, total_rows)
       select v.org_id, v.import_id, v.user_id, 'queued', v.total_rows
       from (select $1::text as org_id, $2::text as import_id, $3::text as user_id, $4::int as total_rows) v
       where v.org_id = $1`,
      [who.orgId, importId, who.userId, parsed.rows.length],
    );
  }, open);

  const batches = chunkRows(parsed.rows, IMPORT_BATCH_SIZE);
  for (const rows of batches) {
    await env.ORDER_IMPORTS.send({
      kind: "batch",
      envelope,
      importId,
      rows,
    });
  }

  const structured = {
    import_id: importId,
    total_rows: parsed.rows.length,
    batches: batches.length,
    status: "queued",
  };
  return ok(
    `Started import ${importId} with ${parsed.rows.length} row(s) in ${batches.length} batch(es). Use get_import_status to check progress.`,
    structured,
  );
}

export function registerImportTools(
  server: McpServer,
  env: ImportEnv,
  who: RequestTenant,
  open?: Connector,
): void {
  server.registerTool(
    "bulk_import_orders",
    {
      description:
        "Import many orders from CSV text in the background. Use when a spreadsheet of orders should be loaded without blocking the chat. Returns an import_id; call get_import_status to watch progress. CSV header must be customer_name,order_date,product_name,quantity.",
      inputSchema: z.object({
        csv_text: z.string().min(1).max(70000).describe("Full CSV text including the header row."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ csv_text }) => startBulkImport(env, who, csv_text, open),
  );

  server.registerTool(
    "get_import_status",
    {
      description:
        "Read one import for this company: rows done, failed rows with row number and reason (first 25 if there are more), and whether it is finished. Use after bulk_import_orders or when the user asks if an import finished.",
      inputSchema: z.object({
        import_id: z.string().min(32).max(32).describe("The import_id returned by bulk_import_orders."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ import_id }) => readImportStatus(who, import_id, open),
  );
}