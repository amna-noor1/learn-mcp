import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { TASK_STATUS_URI } from "./app-widgets";
import { forTenant, type Connector } from "./db";
import { memberRole, type D1Like } from "./membership";
import {
  APPROVAL_EVENT,
  ONE_YEAR_MONTHS,
  SPAN_EVENT,
  plainReason,
  type ReportSummary,
} from "./report-job";
import {
  startSalesReport,
  type ReportToolEnv,
  type ReportWorkflowBinding,
} from "./report-tools";
import { isAdmin, type RequestTenant } from "./tenant";
import { takeWriteSlot } from "./user-state";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
export const TASK_NOT_FOUND = "Task was not found.";
const TASK_TTL_MS = 2 * 24 * 60 * 60 * 1000;
const POLL_MS = 5000;

export type TaskEnv = ReportToolEnv & { DB: D1Like };

type TaskState = "working" | "input_required" | "completed" | "failed" | "cancelled";

type TaskRow = {
  run_id: string;
  user_id: string;
  year: number;
  months: number;
  status: string;
  current_step: string;
  progress: number;
  summary: ReportSummary | null;
  refusal_reason: string | null;
  created_at: string;
  updated_at: string;
};

export type TaskBody = Record<string, unknown>;

export type TaskRead = { found: false } | { found: true; task: TaskBody };

export type TaskWrite =
  | { ok: false; sameAsMissing: true }
  | { ok: false; sameAsMissing: false; message: string }
  | { ok: true };

const reportArgs = z.object({
  year: z.number().int().min(2000).max(2100),
  months: z.number().int().min(1).max(24).optional(),
});

function iso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  const parsed = new Date(String(value ?? ""));
  if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  return new Date().toISOString();
}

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

// The Workflow instance is the source of truth for running, errored, and
// terminated. The sales.reports row is the source for confirmation, approval,
// and the saved summary. Nothing here is kept in Worker memory.
export function mapTaskStatus(workflowStatus: string, rowStatus: string, currentStep: string): TaskState {
  if (rowStatus === "cancelled" || workflowStatus === "terminated") return "cancelled";
  if (workflowStatus === "errored" || rowStatus === "failed" || rowStatus === "refused" || rowStatus === "timed_out") {
    return "failed";
  }
  if (rowStatus === "published") return "completed";
  if (
    rowStatus === "awaiting_confirmation" ||
    rowStatus === "awaiting_approval" ||
    currentStep === "wait_for_span" ||
    currentStep === "wait_for_approval" ||
    workflowStatus === "waiting"
  ) {
    return "input_required";
  }
  return "working";
}

async function loadTask(who: RequestTenant, taskId: string, open?: Connector): Promise<TaskRow | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(taskId)) return null;
  return forTenant(who.connectionString, who.orgId, async (db) => {
    const result = await db.query(
      `select run_id, user_id, year, months, status, current_step, progress, summary,
              refusal_reason, created_at, updated_at
       from sales.reports
       where org_id = $1 and run_id = $2`,
      [who.orgId, taskId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      run_id: String(row.run_id),
      user_id: String(row.user_id),
      year: Number(row.year),
      months: Number(row.months ?? ONE_YEAR_MONTHS),
      status: String(row.status),
      current_step: String(row.current_step),
      progress: Number(row.progress ?? 0),
      summary: asSummary(row.summary),
      refusal_reason: row.refusal_reason ? String(row.refusal_reason) : null,
      created_at: iso(row.created_at),
      updated_at: iso(row.updated_at),
    };
  }, open);
}

async function workflowStatus(binding: ReportWorkflowBinding, taskId: string): Promise<{ status: string; error: string }> {
  try {
    const instance = await binding.get(taskId);
    const status = await instance.status();
    return { status: status.status || "", error: status.error?.message || "" };
  } catch {
    return { status: "", error: "" };
  }
}

function stepMessage(row: TaskRow): string {
  const labels: Record<string, string> = {
    queued: "Queued",
    wait_for_span: "Waiting for confirmation",
    read_orders: "Reading orders",
    compute_totals: "Computing totals",
    save_report: "Saving the summary",
    wait_for_approval: "Waiting for approval",
    publish: "Publishing",
  };
  const label = labels[row.current_step] ?? row.current_step;
  return `${label} (${row.progress}%).`;
}

function elicitation(row: TaskRow): Record<string, unknown> | undefined {
  if (row.status === "awaiting_confirmation" || row.current_step === "wait_for_span") {
    return {
      confirm_span: {
        method: "elicitation/create",
        params: {
          mode: "form",
          message: `This report covers ${row.months} months of orders, which is more than one year (12 months). Confirm to continue. Nothing is published until you confirm.`,
          requestedSchema: {
            type: "object",
            properties: {
              confirm: { type: "boolean", title: "Continue with this large report" },
            },
            required: ["confirm"],
          },
        },
      },
    };
  }
  if (row.status === "awaiting_approval" || row.current_step === "wait_for_approval") {
    return {
      approve_report: {
        method: "elicitation/create",
        params: {
          mode: "form",
          message: "The report is ready. An admin of this company must approve it before it is published.",
          requestedSchema: {
            type: "object",
            properties: {
              approve: { type: "boolean", title: "Publish this report" },
            },
            required: ["approve"],
          },
        },
      },
    };
  }
  return undefined;
}

function reportResult(row: TaskRow): Record<string, unknown> {
  const summary = row.summary;
  const totals = summary ? `${summary.order_count} orders, revenue ${summary.revenue}.` : "No totals were saved.";
  const text = `Report ${row.run_id} for ${row.year} is published. ${totals}`;
  return {
    content: [{ type: "text", text }],
    structuredContent: {
      task_id: row.run_id,
      run_id: row.run_id,
      year: row.year,
      status: "published",
      progress: 100,
      summary,
    },
  };
}

export async function getTask(env: TaskEnv, who: RequestTenant, taskId: string, open?: Connector): Promise<TaskRead> {
  const row = await loadTask(who, taskId, open);
  if (!row) return { found: false };
  const workflow = await workflowStatus(env.SALES_REPORT, taskId);
  const status = mapTaskStatus(workflow.status, row.status, row.current_step);
  const task: TaskBody = {
    resultType: "complete",
    taskId: row.run_id,
    status,
    createdAt: row.created_at,
    lastUpdatedAt: row.updated_at,
    ttlMs: TASK_TTL_MS,
    pollIntervalMs: POLL_MS,
  };
  if (status === "failed") {
    const reason = plainReason(
      new Error(row.refusal_reason || workflow.error || "The report failed. Start a new report with start_sales_report."),
    );
    task.statusMessage = reason;
    task.error = { code: -32000, message: reason };
  } else if (status === "cancelled") {
    task.statusMessage = row.refusal_reason || "The report was cancelled. It was not published.";
  } else if (status === "completed") {
    task.statusMessage = stepMessage(row);
    task.result = reportResult(row);
  } else if (status === "input_required") {
    task.statusMessage = row.status === "awaiting_confirmation"
      ? `This report covers ${row.months} months of orders, which is more than one year. ${stepMessage(row)}`
      : stepMessage(row);
    const requests = elicitation(row);
    if (requests) task.inputRequests = requests;
  } else {
    task.statusMessage = stepMessage(row);
  }
  return { found: true, task };
}

async function markCancelled(who: RequestTenant, taskId: string, reason: string, open?: Connector): Promise<void> {
  await forTenant(who.connectionString, who.orgId, async (db) => {
    await db.query(
      `update sales.reports
       set status = 'cancelled', refusal_reason = $3, published_at = null, updated_at = now()
       where org_id = $1 and run_id = $2 and status <> 'published'`,
      [who.orgId, taskId, reason],
    );
  }, open);
}

async function terminate(binding: ReportWorkflowBinding, taskId: string): Promise<void> {
  try {
    const instance = await binding.get(taskId);
    await instance.terminate();
  } catch {
    // The row is already cancelled, so a missing instance cannot publish later.
  }
}

function flagFrom(response: unknown, field: string): boolean | null {
  if (!response || typeof response !== "object") return null;
  const body = response as { action?: unknown; content?: unknown };
  if (body.action === "decline" || body.action === "cancel") return false;
  const content = body.content;
  if (content && typeof content === "object" && field in content) {
    const value = (content as Record<string, unknown>)[field];
    if (typeof value === "boolean") return value;
  }
  if (body.action === "accept") return true;
  return null;
}

export async function updateTask(
  env: TaskEnv,
  who: RequestTenant,
  taskId: string,
  inputResponses: Record<string, unknown>,
  open?: Connector,
): Promise<TaskWrite> {
  const row = await loadTask(who, taskId, open);
  if (!row) return { ok: false, sameAsMissing: true };
  const slot = await takeWriteSlot(env, who);
  if (!slot.ok) return { ok: false, sameAsMissing: false, message: slot.message };
  const role = await memberRole(env.DB, who.userId, who.orgId);
  const removedReason = "The person who started this report is no longer a member of the company. The task was cancelled.";
  if (!role) {
    await markCancelled(who, taskId, removedReason, open);
    await terminate(env.SALES_REPORT, taskId);
    return { ok: true };
  }

  if (row.status === "awaiting_confirmation" || inputResponses.confirm_span) {
    if (who.userId !== row.user_id) {
      return { ok: false, sameAsMissing: false, message: "Only the person who started this task can confirm it." };
    }
    const confirm = flagFrom(inputResponses.confirm_span, "confirm");
    if (confirm === null) return { ok: false, sameAsMissing: false, message: "Send confirm_span with true or false." };
    if (!confirm) {
      await markCancelled(who, taskId, "The large report was not confirmed. It was not published.", open);
      await terminate(env.SALES_REPORT, taskId);
      return { ok: true };
    }
    // Re-check at the moment the answer arrives. Removal cancels instead of continuing.
    const still = await memberRole(env.DB, who.userId, who.orgId);
    if (!still || who.userId !== row.user_id) {
      await markCancelled(who, taskId, removedReason, open);
      await terminate(env.SALES_REPORT, taskId);
      return { ok: true };
    }
    const instance = await env.SALES_REPORT.get(taskId);
    await instance.sendEvent({ type: SPAN_EVENT, payload: { userId: who.userId, confirm: true } });
    return { ok: true };
  }

  if (row.status === "awaiting_approval" || inputResponses.approve_report) {
    const approve = flagFrom(inputResponses.approve_report, "approve");
    if (!isAdmin(role) || approve !== true) {
      return { ok: false, sameAsMissing: false, message: "Only an admin of this company can approve a report." };
    }
    const instance = await env.SALES_REPORT.get(taskId);
    await instance.sendEvent({ type: APPROVAL_EVENT, payload: { approverUserId: who.userId } });
    return { ok: true };
  }

  return { ok: false, sameAsMissing: false, message: "This task is not waiting for input." };
}

export async function cancelTask(env: TaskEnv, who: RequestTenant, taskId: string, open?: Connector): Promise<TaskWrite> {
  const row = await loadTask(who, taskId, open);
  if (!row) return { ok: false, sameAsMissing: true };
  const slot = await takeWriteSlot(env, who);
  if (!slot.ok) return { ok: false, sameAsMissing: false, message: slot.message };
  if (row.status === "published") {
    return { ok: false, sameAsMissing: false, message: "This report is already published." };
  }
  await markCancelled(who, taskId, "The report was cancelled. It was not published.", open);
  await terminate(env.SALES_REPORT, taskId);
  return { ok: true };
}

export function clientSupportsTasks(message: unknown): boolean {
  if (!message || typeof message !== "object") return false;
  const params = (message as { params?: { _meta?: Record<string, unknown> } }).params;
  const caps = params?._meta?.[ "io.modelcontextprotocol/clientCapabilities" ] as
    | { extensions?: Record<string, unknown> }
    | undefined;
  return Boolean(caps?.extensions && Object.prototype.hasOwnProperty.call(caps.extensions, TASKS_EXTENSION));
}

function rpc(id: unknown, body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: id ?? null, ...body }), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export async function handleTaskRequest(
  request: Request,
  env: TaskEnv,
  who: RequestTenant,
  open?: Connector,
): Promise<Response | null> {
  if (request.method !== "POST") return null;
  let message: { id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    const parsed = await request.clone().json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    message = parsed as typeof message;
  } catch {
    return null;
  }
  const id = message.id;
  const params = message.params ?? {};
  if (message.method === "tasks/get" || message.method === "tasks/update" || message.method === "tasks/cancel") {
    const taskId = typeof params.taskId === "string" ? params.taskId : "";
    if (message.method === "tasks/get") {
      const read = await getTask(env, who, taskId, open);
      if (!read.found) return rpc(id, { error: { code: -32001, message: TASK_NOT_FOUND } });
      return rpc(id, { result: read.task });
    }
    const write = message.method === "tasks/cancel"
      ? await cancelTask(env, who, taskId, open)
      : await updateTask(env, who, taskId, (params.inputResponses as Record<string, unknown>) ?? {}, open);
    if (!write.ok && write.sameAsMissing) return rpc(id, { error: { code: -32001, message: TASK_NOT_FOUND } });
    if (!write.ok) return rpc(id, { error: { code: -32000, message: write.message } });
    return rpc(id, { result: { resultType: "complete" } });
  }
  if (message.method === "tools/call" && params.name === "generate_sales_report" && clientSupportsTasks(message)) {
    const parsed = reportArgs.safeParse(params.arguments ?? {});
    if (!parsed.success) return rpc(id, { error: { code: -32602, message: "year and months are not valid." } });
    const started = await startSalesReport(env, who, parsed.data.year, open, parsed.data.months ?? ONE_YEAR_MONTHS);
    if ("isError" in started && started.isError) {
      return rpc(id, { result: started });
    }
    const taskId = String((started.structuredContent as { run_id?: string }).run_id ?? "");
    const read = await getTask(env, who, taskId, open);
    if (!read.found) return rpc(id, { error: { code: -32000, message: "The report could not be started." } });
    return rpc(id, { result: { ...read.task, resultType: "task" } });
  }
  return null;
}

export function registerTaskTool(server: McpServer, env: TaskEnv, who: RequestTenant, open?: Connector): void {
  registerAppTool(
    server,
    "generate_sales_report",
    {
      description:
        "Start a sales report as an MCP task when the client supports tasks. Returns a task handle immediately. The task id is the Workflow instance id. Use tasks/get to read progress and the short finished summary. A span longer than 12 months waits for confirmation. Clients without tasks should use start_sales_report and get_report_status instead. Do not send a company id.",
      _meta: { ui: { resourceUri: TASK_STATUS_URI } },
      inputSchema: z.object({
        year: z.number().int().min(2000).max(2100).describe("Calendar year the report starts in, such as 2026."),
        months: z.number().int().min(1).max(24).optional().describe("Months of orders from January of year. Default 12. More than 12 asks for confirmation."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ year, months }) => startSalesReport(env, who, year, open, months ?? ONE_YEAR_MONTHS),
  );
}
