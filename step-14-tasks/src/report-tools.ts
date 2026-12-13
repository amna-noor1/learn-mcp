import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { forTenant, type Connector } from "./db";
import { APPROVAL_EVENT, ONE_YEAR_MONTHS, plainReason, WORKFLOW_NAME, type ApprovalPayload, type ReportParams, type ReportSummary } from "./report-job";
import { isAdmin, tenantEnvelope, type RequestTenant } from "./tenant";
import { takeWriteSlot } from "./user-state";

const RUN_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type WorkflowStatus = {
  status: string;
  error?: { name?: string; message?: string };
  output?: unknown;
};

export type ReportWorkflowBinding = {
  create(options: { id: string; params: ReportParams }): Promise<{ id: string }>;
  get(id: string): Promise<{
    status(): Promise<WorkflowStatus>;
    sendEvent(event: { type: string; payload: ApprovalPayload | { userId: string; confirm: boolean } }): Promise<void>;
    terminate(): Promise<void>;
  }>;
};

export type ReportToolEnv = {
  SALES_REPORT: ReportWorkflowBinding;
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

type ReportRow = {
  run_id: string;
  year: number;
  status: string;
  current_step: string;
  summary: ReportSummary | null;
  refusal_reason: string | null;
  published_at: string | null;
};

function asSummary(value: unknown): ReportSummary | null {
  let parsed = value;
  if (typeof value === "string") {
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object") return null;
  const row = parsed as ReportSummary;
  if (typeof row.revenue !== "string" || typeof row.order_count !== "number") return null;
  return {
    year: Number(row.year),
    pages_read: Number(row.pages_read ?? 0),
    order_count: Number(row.order_count),
    revenue: row.revenue,
    by_month: Array.isArray(row.by_month) ? row.by_month.slice(0, 8) : [],
    by_product: Array.isArray(row.by_product) ? row.by_product.slice(0, 8) : [],
    by_customer: Array.isArray(row.by_customer) ? row.by_customer.slice(0, 8) : [],
  };
}

async function loadReport(who: RequestTenant, runId: string, open?: Connector): Promise<ReportRow | null> {
  if (!RUN_ID.test(runId)) return null;
  return forTenant(who.connectionString, who.orgId, async (db) => {
    const result = await db.query(
      `select run_id, year, status, current_step, summary, refusal_reason, published_at
       from sales.reports
       where org_id = $1 and run_id = $2`,
      [who.orgId, runId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      run_id: String(row.run_id),
      year: Number(row.year),
      status: String(row.status),
      current_step: String(row.current_step),
      summary: asSummary(row.summary),
      refusal_reason: row.refusal_reason ? String(row.refusal_reason) : null,
      published_at: row.published_at ? String(row.published_at) : null,
    };
  }, open);
}

function finishedView(row: ReportRow): Record<string, unknown> {
  const summary = row.summary
    ? {
        year: row.summary.year,
        order_count: row.summary.order_count,
        revenue: row.summary.revenue,
        pages_read: row.summary.pages_read,
        by_month: row.summary.by_month,
        by_product: row.summary.by_product,
        by_customer: row.summary.by_customer,
      }
    : null;
  return {
    run_id: row.run_id,
    year: row.year,
    status: row.status,
    current_step: row.current_step,
    published: row.status === "published",
    summary,
    reason: row.refusal_reason,
  };
}

export async function startSalesReport(
  env: ReportToolEnv,
  who: RequestTenant,
  year: number,
  open?: Connector,
  months = ONE_YEAR_MONTHS,
): Promise<ReturnType<typeof ok> | ReturnType<typeof fail>> {
  const slot = await takeWriteSlot(env, who);
  if (!slot.ok) return limited(slot.message, slot.retryAfterSeconds);
  const envelope = tenantEnvelope(who, who.requestId);
  const runId = crypto.randomUUID();
  const span = months > ONE_YEAR_MONTHS;
  const status = span ? "awaiting_confirmation" : "queued";
  const step = span ? "wait_for_span" : "queued";
  const progress = span ? 10 : 0;
  await forTenant(who.connectionString, who.orgId, async (db) => {
    await db.query(
      `insert into sales.reports (org_id, run_id, user_id, year, months, status, current_step, progress)
       select v.org_id, v.run_id, v.user_id, v.year, v.months, v.status, v.step, v.progress
       from (select $1::text as org_id, $2::text as run_id, $3::text as user_id, $4::int as year,
                    $5::int as months, $6::text as status, $7::text as step, $8::int as progress) v
       where v.org_id = $1`,
      [who.orgId, runId, who.userId, year, months, status, step, progress],
    );
  }, open);
  try {
    await env.SALES_REPORT.create({
      id: runId,
      params: { ...envelope, year, months },
    });
  } catch (error) {
    await forTenant(who.connectionString, who.orgId, async (db) => {
      await db.query(
        `update sales.reports
         set status = 'failed', current_step = 'queued', refusal_reason = $3, updated_at = now()
         where org_id = $1 and run_id = $2`,
        [who.orgId, runId, plainReason(error)],
      );
    }, open);
    return fail("The report could not be started. Start a new report with start_sales_report.", {
      error: "The report could not be started. Start a new report with start_sales_report.",
      step: "queued",
      next: "Start a new report with start_sales_report.",
    });
  }
  return ok(
    span
      ? `Started sales report ${runId} for ${months} months from ${year}. That is more than one year, so it is waiting for confirmation before any orders are read.`
      : `Started sales report ${runId} for ${year}. It is queued on ${WORKFLOW_NAME}. Call get_report_status with this run_id. Do not wait in this call.`,
    {
      run_id: runId,
      year,
      months,
      status,
      progress,
      workflow: WORKFLOW_NAME,
    },
  );
}

export async function getReportStatus(
  env: ReportToolEnv,
  who: RequestTenant,
  runId: string,
  open?: Connector,
): Promise<ReturnType<typeof ok> | ReturnType<typeof fail>> {
  const row = await loadReport(who, runId, open);
  if (!row) return fail("Report was not found for this company.");

  let workflowStatus = "";
  let workflowError = "";
  if (row.status === "queued" || row.status === "running" || row.status === "awaiting_approval") {
    try {
      const instance = await env.SALES_REPORT.get(runId);
      const status = await instance.status();
      workflowStatus = status.status;
      if (status.status === "errored" || status.status === "terminated") {
        workflowError = status.error?.message || status.status;
      }
    } catch {
      workflowStatus = "unknown";
    }
  }

  if (workflowError) {
    const reason = plainReason(new Error(workflowError));
    const next = "Start a new report with start_sales_report. This run will not continue.";
    const text = `Report ${runId} failed at step ${row.current_step}. ${reason} ${next}`;
    return ok(text, {
      run_id: runId,
      status: "failed",
      current_step: row.current_step,
      error: { step: row.current_step, reason, next },
      summary: null,
    });
  }

  if (
    row.status === "published" ||
    row.status === "refused" ||
    row.status === "timed_out" ||
    row.status === "failed" ||
    row.status === "cancelled"
  ) {
    const view = finishedView(row);
    const reason = row.refusal_reason ? ` ${row.refusal_reason}` : "";
    const totals = row.summary ? ` ${row.summary.order_count} orders, revenue ${row.summary.revenue}.` : "";
    const text = `Report ${runId} is ${row.status}.${totals}${reason}`;
    return ok(text, view);
  }

  const text = `Report ${runId} is ${row.status} at step ${row.current_step}. Workflow state: ${workflowStatus || "running"}.`;
  return ok(text, {
    run_id: runId,
    status: row.status,
    current_step: row.current_step,
    workflow_status: workflowStatus || "running",
    summary: null,
    error: null,
  });
}

export async function approveReport(
  env: ReportToolEnv,
  who: RequestTenant,
  runId: string,
  open?: Connector,
): Promise<ReturnType<typeof ok> | ReturnType<typeof fail>> {
  const slot = await takeWriteSlot(env, who);
  if (!slot.ok) return limited(slot.message, slot.retryAfterSeconds);
  if (!isAdmin(who.role)) {
    return fail("Only an admin of this company can approve a report.", {
      error: "Only an admin of this company can approve a report.",
    });
  }
  const row = await loadReport(who, runId, open);
  if (!row) return fail("Report was not found for this company.");
  if (row.status !== "awaiting_approval") {
    return fail(`This report is ${row.status}, so it is not waiting for approval.`, {
      error: `This report is ${row.status}, so it is not waiting for approval.`,
      status: row.status,
    });
  }
  try {
    const instance = await env.SALES_REPORT.get(runId);
    await instance.sendEvent({ type: APPROVAL_EVENT, payload: { approverUserId: who.userId } });
  } catch (error) {
    return fail(`The approval could not be sent. ${plainReason(error)} Check get_report_status and try again.`, {
      error: "The approval could not be sent. Check get_report_status and try again.",
      step: row.current_step,
      next: "Check get_report_status and try again.",
    });
  }
  return ok(
    `Approval sent for report ${runId}. The publish step re-checks that you are still an admin and that the starter is still a member before it publishes.`,
    { run_id: runId, status: "approval_sent", current_step: "wait_for_approval" },
  );
}

export function registerReportTools(
  server: McpServer,
  env: ReportToolEnv,
  who: RequestTenant,
  open?: Connector,
): void {
  server.registerTool(
    "start_sales_report",
    {
      description:
        "Start a durable year-end sales report for the signed-in company. Returns a run_id immediately. The report reads orders in pages, totals them, and waits for an admin to approve it. Use get_report_status to check progress. Do not wait for the report to finish in this call.",
      inputSchema: z.object({
        year: z.number().int().min(2000).max(2100).describe("Calendar year to include, such as 2026."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ year }) => startSalesReport(env, who, year, open),
  );

  server.registerTool(
    "get_report_status",
    {
      description:
        "Read one sales-report run for this company only. Returns the current step, a plain error and what to do next when it failed, and a short summary when it has finished. It never returns raw order pages. Another company's run_id is not found.",
      inputSchema: z.object({
        run_id: z.string().uuid().describe("The run_id returned by start_sales_report."),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ run_id }) => getReportStatus(env, who, run_id, open),
  );

  server.registerTool(
    "approve_report",
    {
      description:
        "Approve a sales report that is waiting for an admin of this company. Sends the approval event. Publishing still re-checks the approver and the starter in the database. A member who is not an admin cannot call this. Another company's run_id is not found.",
      inputSchema: z.object({
        run_id: z.string().uuid().describe("The run_id returned by start_sales_report."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ run_id }) => approveReport(env, who, run_id, open),
  );
}
