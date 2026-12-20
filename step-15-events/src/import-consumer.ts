import { forTenant, type Connector } from "./db";
import { memberRole, type D1Like } from "./membership";
import { placeOrder } from "./orders";
import { routeTenant, type HyperdriveEnv } from "./router";
import { recheckAuthority, type TenantEnvelope } from "./tenant";
import type { ImportCsvRow, ImportMessage } from "./import-tools";
import { ORDER_IMPORTS_DLQ, ORDER_IMPORTS_QUEUE } from "./import-tools";
import type { EventPublishEnv } from "./events";

const writerRoles = new Set(["owner", "admin", "member"]);

export class ImportRetry extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ImportRetry";
  }
}

export type QueueMessage = {
  body: ImportMessage;
  ack(): void;
  retry(): void;
};

export type QueueBatch = {
  queue: string;
  messages: QueueMessage[];
};

type ImportEnv = HyperdriveEnv & { DB: D1Like } & EventPublishEnv;

function parseQuantity(raw: string): { ok: true; value: number } | { ok: false; reason: string } {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) return { ok: false, reason: "Quantity must be a whole number." };
  const value = Number(trimmed);
  if (!Number.isInteger(value)) return { ok: false, reason: "Quantity must be a whole number." };
  if (value < 1) return { ok: false, reason: "Quantity must be at least 1." };
  return { ok: true, value };
}

async function refuseImport(
  connectionString: string,
  orgId: string,
  importId: string,
  reason: string,
  open?: Connector,
): Promise<void> {
  await forTenant(connectionString, orgId, async (db) => {
    await db.query(
      `update sales.imports
       set status = 'refused', refused_reason = $3, finished_at = coalesce(finished_at, now())
       where org_id = $1 and import_id = $2 and status not in ('finished', 'refused')`,
      [orgId, importId, reason],
    );
  }, open);
}

async function claimRow(
  connectionString: string,
  orgId: string,
  importId: string,
  rowNumber: number,
  open?: Connector,
): Promise<"new" | "skip"> {
  return forTenant(connectionString, orgId, async (db) => {
    const claim = await db.query(
      `insert into sales.import_rows (org_id, import_id, row_number, status, reason)
       select v.org_id, v.import_id, v.row_number, 'pending', null
       from (select $1::text as org_id, $2::text as import_id, $3::int as row_number) v
       where v.org_id = $1
       on conflict (org_id, import_id, row_number) do nothing
       returning row_number`,
      [orgId, importId, rowNumber],
    );
    if (claim.rows.length > 0) return "new";
    const existing = await db.query(
      `select status from sales.import_rows where org_id = $1 and import_id = $2 and row_number = $3`,
      [orgId, importId, rowNumber],
    );
    if (existing.rows.length === 0) return "new";
    const status = String(existing.rows[0].status);
    if (status === "pending") return "new";
    return "skip";
  }, open);
}

async function failRow(
  connectionString: string,
  orgId: string,
  importId: string,
  rowNumber: number,
  reason: string,
  open?: Connector,
): Promise<void> {
  await forTenant(connectionString, orgId, async (db) => {
    await db.query(
      `update sales.import_rows set status = 'failed', reason = $4
       where org_id = $1 and import_id = $2 and row_number = $3 and status = 'pending'`,
      [orgId, importId, rowNumber, reason],
    );
    await db.query(
      `update sales.imports
       set rows_failed = rows_failed + 1,
           status = case when status = 'queued' then 'processing' else status end
       where org_id = $1 and import_id = $2`,
      [orgId, importId],
    );
  }, open);
}

async function succeedRow(
  connectionString: string,
  orgId: string,
  importId: string,
  rowNumber: number,
  open?: Connector,
): Promise<void> {
  await forTenant(connectionString, orgId, async (db) => {
    await db.query(
      `update sales.import_rows set status = 'success', reason = null
       where org_id = $1 and import_id = $2 and row_number = $3 and status = 'pending'`,
      [orgId, importId, rowNumber],
    );
    await db.query(
      `update sales.imports
       set rows_done = rows_done + 1,
           status = case when status = 'queued' then 'processing' else status end
       where org_id = $1 and import_id = $2`,
      [orgId, importId],
    );
  }, open);
}

async function maybeFinishImport(connectionString: string, orgId: string, importId: string, open?: Connector): Promise<void> {
  await forTenant(connectionString, orgId, async (db) => {
    await db.query(
      `update sales.imports
       set status = 'finished', finished_at = now()
       where org_id = $1 and import_id = $2
         and status not in ('refused')
         and rows_done + rows_failed >= total_rows`,
      [orgId, importId],
    );
  }, open);
}

async function loadImportGate(
  connectionString: string,
  orgId: string,
  importId: string,
  open?: Connector,
): Promise<{ status: string; user_id: string } | null> {
  return forTenant(connectionString, orgId, async (db) => {
    const result = await db.query(
      `select status, user_id from sales.imports where org_id = $1 and import_id = $2`,
      [orgId, importId],
    );
    if (result.rows.length === 0) return null;
    return { status: String(result.rows[0].status), user_id: String(result.rows[0].user_id) };
  }, open);
}

function buildTenant(envelope: TenantEnvelope, route: { connectionString: string; binding: string; tier: "shared" | "dedicated" }) {
  return {
    orgId: envelope.orgId,
    userId: envelope.userId,
    role: "member" as const,
    tier: route.tier,
    connectionString: route.connectionString,
    binding: route.binding,
    requestId: envelope.requestId,
  };
}

function validateRow(row: ImportCsvRow): { ok: true; quantity: number } | { ok: false; reason: string } {
  if (!row.customer_name.trim()) return { ok: false, reason: "customer_name is empty." };
  if (!row.product_name.trim()) return { ok: false, reason: "product_name is empty." };
  if (!row.order_date.trim()) return { ok: false, reason: "order_date is empty." };
  const qty = parseQuantity(row.quantity);
  if (!qty.ok) return { ok: false, reason: qty.reason };
  return { ok: true, quantity: qty.value };
}

async function processRow(
  env: ImportEnv,
  envelope: TenantEnvelope,
  importId: string,
  row: ImportCsvRow,
  open?: Connector,
): Promise<"done" | "skip" | "refused"> {
  const route = await routeTenant(env, envelope.orgId, open);
  const gate = await loadImportGate(route.connectionString, envelope.orgId, importId, open);
  if (!gate) return "skip";
  if (gate.status === "refused" || gate.status === "finished") return "skip";

  const authority = await recheckAuthority(envelope, (userId, orgId) => memberRole(env.DB, userId, orgId));
  if (!authority.ok || !writerRoles.has(authority.role)) {
    await refuseImport(route.connectionString, envelope.orgId, importId, authority.ok ? "role cannot import" : authority.reason, open);
    return "refused";
  }

  const validation = validateRow(row);
  const claim = await claimRow(route.connectionString, envelope.orgId, importId, row.rowNumber, open);
  if (claim === "skip") return "skip";

  if (!validation.ok) {
    await failRow(route.connectionString, envelope.orgId, importId, row.rowNumber, validation.reason, open);
    await maybeFinishImport(route.connectionString, envelope.orgId, importId, open);
    return "done";
  }

  const who = buildTenant(envelope, route);
  try {
    const placed = await placeOrder(
      who,
      {
        customer_name: row.customer_name,
        order_date: row.order_date,
        items: [{ product_name: row.product_name, quantity: validation.quantity }],
      },
      open,
      env,
    );
    if (!placed.ok) {
      await failRow(route.connectionString, envelope.orgId, importId, row.rowNumber, placed.error, open);
      await maybeFinishImport(route.connectionString, envelope.orgId, importId, open);
      return "done";
    }
    await succeedRow(route.connectionString, envelope.orgId, importId, row.rowNumber, open);
    await maybeFinishImport(route.connectionString, envelope.orgId, importId, open);
    return "done";
  } catch {
    throw new ImportRetry("database error");
  }
}

async function processDlqMessage(env: ImportEnv, message: ImportMessage, open?: Connector): Promise<void> {
  const envelope = message.envelope;
  const route = await routeTenant(env, envelope.orgId, open);
  for (const row of message.rows) {
    const claim = await claimRow(route.connectionString, envelope.orgId, message.importId, row.rowNumber, open);
    if (claim === "skip") continue;
    await failRow(
      route.connectionString,
      envelope.orgId,
      message.importId,
      row.rowNumber,
      "Message moved to the dead-letter queue after retries.",
      open,
    );
    await maybeFinishImport(route.connectionString, envelope.orgId, message.importId, open);
  }
}

export async function handleImportQueue(batch: QueueBatch, env: ImportEnv, open?: Connector): Promise<void> {
  const isDlq = batch.queue === ORDER_IMPORTS_DLQ;
  for (const message of batch.messages) {
    try {
      const body = message.body;
      if (!body || body.kind !== "batch" || !body.envelope || !body.importId || !Array.isArray(body.rows)) {
        message.ack();
        continue;
      }
      if (isDlq) {
        await processDlqMessage(env, body, open);
        message.ack();
        continue;
      }
      let refused = false;
      for (const row of body.rows) {
        const outcome = await processRow(env, body.envelope, body.importId, row, open);
        if (outcome === "refused") {
          refused = true;
          break;
        }
      }
      if (refused) {
        message.ack();
        continue;
      }
      message.ack();
    } catch (error) {
      if (error instanceof ImportRetry) {
        message.retry();
        continue;
      }
      throw error;
    }
  }
}