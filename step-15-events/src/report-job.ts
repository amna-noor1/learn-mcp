import { forTenant, safeMessage, type Connector } from "./db";
import { memberRole, type D1Like } from "./membership";
import { routeTenant, type HyperdriveEnv } from "./router";
import { isAdmin, type TenantEnvelope } from "./tenant";

export const APPROVAL_EVENT = "report-approval";
export const SPAN_EVENT = "report-span-confirm";
export const APPROVAL_TIMEOUT = "2 days";
export const ORDER_PAGE_SIZE = 100;
export const SUMMARY_LIMIT = 8;
export const WORKFLOW_NAME = "learn-mcp-step-15-generate-sales-report";
export const ONE_YEAR_MONTHS = 12;

export type ReportParams = TenantEnvelope & {
  year: number;
  months?: number;
};

export type SpanPayload = {
  userId: string;
  confirm: boolean;
};

export type ReportRun = ReportParams & {
  runId: string;
};

export type ReportWorkflowEnv = HyperdriveEnv & {
  DB: D1Like;
  open?: Connector;
};

type MoneyRow = {
  orders: number;
  revenueCents: number;
};

export type PageRollup = {
  pages: number;
  orders: number;
  revenueCents: number;
  months: Record<string, MoneyRow>;
  products: Record<string, { units: number; revenueCents: number }>;
  customers: Record<string, MoneyRow>;
};

export type ReportSummary = {
  year: number;
  pages_read: number;
  order_count: number;
  revenue: string;
  by_month: Array<{ month: string; orders: number; revenue: string }>;
  by_product: Array<{ product: string; units: number; revenue: string }>;
  by_customer: Array<{ customer: string; orders: number; revenue: string }>;
};

export type ApprovalPayload = {
  approverUserId: string;
};

export type ReportStepApi = {
  do<T>(name: string, callback: () => Promise<T>): Promise<T>;
  waitForEvent<T>(name: string, options: { type: string; timeout?: string | number }): Promise<{ payload: T; type: string }>;
};

export type ReportOutcome = {
  status: "published" | "refused" | "timed_out" | "cancelled";
  run_id: string;
  year: number;
  order_count: number;
  revenue: string;
  reason: string | null;
};

const emptyRollup = (): PageRollup => ({
  pages: 0,
  orders: 0,
  revenueCents: 0,
  months: {},
  products: {},
  customers: {},
});

export function money(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${sign}${whole}.${frac}`;
}

function centsOf(value: unknown): number {
  const text = String(value ?? "0").trim();
  const negative = text.startsWith("-");
  const [whole, frac = ""] = text.replace("-", "").split(".");
  const padded = (frac.replace(/\D/g, "") + "00").slice(0, 2);
  const parsed = Number(whole.replace(/\D/g, "") || "0") * 100 + Number(padded);
  return negative ? -parsed : parsed;
}

function addMoney(map: Record<string, MoneyRow>, key: string, orders: number, revenueCents: number): void {
  const current = map[key] ?? { orders: 0, revenueCents: 0 };
  current.orders += orders;
  current.revenueCents += revenueCents;
  map[key] = current;
}

export function foldLines(rows: Record<string, unknown>[], pageSize: number): { rollup: PageRollup; lastOrderId: number; orderCount: number } {
  const rollup = emptyRollup();
  const seen = new Set<number>();
  let lastOrderId = 0;
  for (const row of rows) {
    const orderId = Number(row.order_id);
    lastOrderId = Math.max(lastOrderId, orderId);
    const lineCents = centsOf(row.line_total);
    const units = Number(row.quantity);
    const month = String(row.month);
    const product = String(row.product);
    const customer = String(row.customer);
    if (!seen.has(orderId)) {
      seen.add(orderId);
      rollup.orders += 1;
      addMoney(rollup.months, month, 1, 0);
      addMoney(rollup.customers, customer, 1, 0);
    }
    rollup.revenueCents += lineCents;
    addMoney(rollup.months, month, 0, lineCents);
    addMoney(rollup.customers, customer, 0, lineCents);
    const productRow = rollup.products[product] ?? { units: 0, revenueCents: 0 };
    productRow.units += units;
    productRow.revenueCents += lineCents;
    rollup.products[product] = productRow;
  }
  if (seen.size > 0) rollup.pages = 1;
  // pageSize is part of the caller's loop. Returning it here keeps the fold pure.
  void pageSize;
  return { rollup, lastOrderId, orderCount: seen.size };
}

export function mergeRollups(pages: PageRollup[]): PageRollup {
  const merged = emptyRollup();
  for (const page of pages) {
    merged.pages += page.pages;
    merged.orders += page.orders;
    merged.revenueCents += page.revenueCents;
    for (const [key, value] of Object.entries(page.months)) addMoney(merged.months, key, value.orders, value.revenueCents);
    for (const [key, value] of Object.entries(page.customers)) addMoney(merged.customers, key, value.orders, value.revenueCents);
    for (const [key, value] of Object.entries(page.products)) {
      const current = merged.products[key] ?? { units: 0, revenueCents: 0 };
      current.units += value.units;
      current.revenueCents += value.revenueCents;
      merged.products[key] = current;
    }
  }
  return merged;
}

function topMoney(map: Record<string, MoneyRow>, label: "month" | "customer"): Array<Record<string, string | number>> {
  return Object.entries(map)
    .sort((a, b) => b[1].revenueCents - a[1].revenueCents || a[0].localeCompare(b[0]))
    .slice(0, SUMMARY_LIMIT)
    .map(([name, value]) => ({
      [label]: name,
      orders: value.orders,
      revenue: money(value.revenueCents),
    }));
}

export function toSummary(rollup: PageRollup, year: number): ReportSummary {
  const byProduct = Object.entries(rollup.products)
    .sort((a, b) => b[1].revenueCents - a[1].revenueCents || a[0].localeCompare(b[0]))
    .slice(0, SUMMARY_LIMIT)
    .map(([product, value]) => ({
      product,
      units: value.units,
      revenue: money(value.revenueCents),
    }));
  return {
    year,
    pages_read: rollup.pages,
    order_count: rollup.orders,
    revenue: money(rollup.revenueCents),
    by_month: topMoney(rollup.months, "month") as ReportSummary["by_month"],
    by_product: byProduct,
    by_customer: topMoney(rollup.customers, "customer") as ReportSummary["by_customer"],
  };
}

export function isTimeoutError(error: unknown): boolean {
  const name = error instanceof Error ? error.name : "";
  const message = error instanceof Error ? error.message : String(error);
  return name === "TimeoutError" || /timed out|timeout/i.test(message);
}

export function plainReason(error: unknown): string {
  return safeMessage(error).replace(/\s+/g, " ").slice(0, 180);
}

async function touchStep(
  env: ReportWorkflowEnv,
  run: ReportRun,
  stepName: string,
  status: string,
  progress: number,
): Promise<void> {
  const route = await routeTenant(env, run.orgId, env.open);
  await forTenant(route.connectionString, run.orgId, async (db) => {
    await db.query(
      `update sales.reports
       set current_step = $3, status = $4, progress = $5, updated_at = now()
       where org_id = $1 and run_id = $2 and status <> 'cancelled'`,
      [run.orgId, run.runId, stepName, status, progress],
    );
  }, env.open);
}

export async function readYearInPages(env: ReportWorkflowEnv, run: ReportRun, pageSize = ORDER_PAGE_SIZE): Promise<PageRollup> {
  const route = await routeTenant(env, run.orgId, env.open);
  return forTenant(route.connectionString, run.orgId, async (db) => {
    await db.query(
      `update sales.reports
       set current_step = 'read_orders', status = 'running', progress = 35, updated_at = now()
       where org_id = $1 and run_id = $2 and status <> 'cancelled'`,
      [run.orgId, run.runId],
    );
    const pages: PageRollup[] = [];
    let cursor = 0;
    const start = `${run.year}-01-01`;
    for (;;) {
      const lines = await db.query(
        `with page as (
           select o.order_id
           from sales.orders o
           where o.org_id = $1
             and o.order_date >= $2::date
             and o.order_date < ($2::date + ($5::int * interval '1 month'))
             and o.order_id > $3
           order by o.order_id
           limit $4
         )
         select p.order_id,
                to_char(o.order_date, 'YYYY-MM') as month,
                c.name as customer,
                pr.name as product,
                i.quantity,
                (i.quantity * i.unit_price) as line_total
         from page p
         join sales.orders o on o.org_id = $1 and o.order_id = p.order_id
         join sales.customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
         join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
         join sales.products pr on pr.org_id = i.org_id and pr.product_id = i.product_id
         where o.org_id = $1
         order by p.order_id, pr.name`,
        [run.orgId, start, cursor, pageSize, run.months ?? ONE_YEAR_MONTHS],
      );
      if (lines.rows.length === 0) break;
      const folded = foldLines(lines.rows, pageSize);
      folded.rollup.pages = 1;
      pages.push(folded.rollup);
      cursor = folded.lastOrderId;
      if (folded.orderCount < pageSize) break;
    }
    return mergeRollups(pages);
  }, env.open);
}

async function saveSummary(env: ReportWorkflowEnv, run: ReportRun, summary: ReportSummary): Promise<{ saved: true }> {
  const route = await routeTenant(env, run.orgId, env.open);
  await forTenant(route.connectionString, run.orgId, async (db) => {
    await db.query(
      `insert into sales.reports (org_id, run_id, user_id, year, status, current_step, summary, progress, updated_at)
       select v.org_id, v.run_id, v.user_id, v.year, 'awaiting_approval', 'wait_for_approval', v.summary::jsonb, 85, now()
       from (select $1::text as org_id, $2::text as run_id, $3::text as user_id, $4::int as year, $5::text as summary) v
       where v.org_id = $1
       on conflict (org_id, run_id) do update
         set status = 'awaiting_approval',
             current_step = 'wait_for_approval',
             summary = excluded.summary,
             year = excluded.year,
             progress = 85,
             updated_at = now()
       where sales.reports.org_id = excluded.org_id
         and sales.reports.status <> 'cancelled'`,
      [run.orgId, run.runId, run.userId, run.year, JSON.stringify(summary)],
    );
  }, env.open);
  return { saved: true };
}

async function finishReport(
  env: ReportWorkflowEnv,
  run: ReportRun,
  summary: ReportSummary,
  approval: ApprovalPayload | null,
  timedOut: boolean,
): Promise<ReportOutcome> {
  const route = await routeTenant(env, run.orgId, env.open);
  const stopped = await forTenant(route.connectionString, run.orgId, async (db) => {
    const current = await db.query(
      `select status, refusal_reason from sales.reports where org_id = $1 and run_id = $2`,
      [run.orgId, run.runId],
    );
    const status = current.rows[0] ? String(current.rows[0].status) : "";
    if (status !== "cancelled") return null;
    const reason = current.rows[0]?.refusal_reason
      ? String(current.rows[0].refusal_reason)
      : "The report was cancelled. It was not published.";
    return reason;
  }, env.open);
  if (stopped) {
    return {
      status: "cancelled",
      run_id: run.runId,
      year: run.year,
      order_count: summary.order_count,
      revenue: summary.revenue,
      reason: stopped,
    };
  }
  if (timedOut || !approval) {
    const reason = "Approval did not arrive within 2 days. The report was not published. Start a new report if you still need it.";
    await forTenant(route.connectionString, run.orgId, async (db) => {
      await db.query(
        `update sales.reports
         set status = 'timed_out', current_step = 'publish', refusal_reason = $3, published_at = null, updated_at = now()
         where org_id = $1 and run_id = $2`,
        [run.orgId, run.runId, reason],
      );
    }, env.open);
    return { status: "timed_out", run_id: run.runId, year: run.year, order_count: summary.order_count, revenue: summary.revenue, reason };
  }

  const starterRole = await memberRole(env.DB, run.userId, run.orgId);
  const approverRole = await memberRole(env.DB, approval.approverUserId, run.orgId);
  let reason: string | null = null;
  if (!starterRole) {
    reason = "The person who started this report is no longer a member of the company. The report was not published.";
  } else if (!approverRole || !isAdmin(approverRole)) {
    reason = "The approver is no longer an admin of this company. The report was not published.";
  }

  if (reason) {
    await forTenant(route.connectionString, run.orgId, async (db) => {
      await db.query(
        `update sales.reports
         set status = 'refused', current_step = 'publish', approver_user_id = $3, refusal_reason = $4,
             published_at = null, updated_at = now()
         where org_id = $1 and run_id = $2`,
        [run.orgId, run.runId, approval.approverUserId, reason],
      );
    }, env.open);
    return { status: "refused", run_id: run.runId, year: run.year, order_count: summary.order_count, revenue: summary.revenue, reason };
  }

  const published = await forTenant(route.connectionString, run.orgId, async (db) => {
    const result = await db.query(
      `update sales.reports
       set status = 'published', current_step = 'publish', approver_user_id = $3, refusal_reason = null,
           progress = 100, published_at = coalesce(published_at, now()), updated_at = now()
       where org_id = $1 and run_id = $2 and status <> 'cancelled'
       returning run_id`,
      [run.orgId, run.runId, approval.approverUserId],
    );
    return result.rows.length > 0;
  }, env.open);
  if (!published) {
    return {
      status: "cancelled",
      run_id: run.runId,
      year: run.year,
      order_count: summary.order_count,
      revenue: summary.revenue,
      reason: "The report was cancelled. It was not published.",
    };
  }
  return {
    status: "published",
    run_id: run.runId,
    year: run.year,
    order_count: summary.order_count,
    revenue: summary.revenue,
    reason: null,
  };
}

function cancelledOutcome(run: ReportRun, reason: string): ReportOutcome {
  return { status: "cancelled", run_id: run.runId, year: run.year, order_count: 0, revenue: "0.00", reason };
}

// A span longer than a year waits here. The answer is checked again in the
// database: the starter must still be a member, and a cancelled row never continues.
async function spanGate(
  env: ReportWorkflowEnv,
  run: ReportRun,
  decision: SpanPayload | null,
  timedOut: boolean,
): Promise<{ proceed: boolean; outcome: ReportOutcome }> {
  const route = await routeTenant(env, run.orgId, env.open);
  const starterRole = await memberRole(env.DB, run.userId, run.orgId);
  return forTenant(route.connectionString, run.orgId, async (db) => {
    const current = await db.query(
      `select status from sales.reports where org_id = $1 and run_id = $2`,
      [run.orgId, run.runId],
    );
    const status = current.rows[0] ? String(current.rows[0].status) : "";
    if (status === "cancelled") {
      return { proceed: false, outcome: cancelledOutcome(run, "The report was cancelled. It was not published.") };
    }
    let nextStatus = "";
    let reason = "";
    if (!starterRole) {
      nextStatus = "cancelled";
      reason = "The person who started this report is no longer a member of the company. The task was cancelled.";
    } else if (decision && decision.userId !== run.userId) {
      nextStatus = "cancelled";
      reason = "The confirmation did not come from the person who started this report. The task was cancelled.";
    } else if (timedOut) {
      nextStatus = "timed_out";
      reason = "Confirmation did not arrive within 2 days. The report was not published.";
    } else if (!decision?.confirm) {
      nextStatus = "cancelled";
      reason = "The large report was not confirmed. It was not published.";
    }
    if (nextStatus) {
      await db.query(
        `update sales.reports
         set status = $3, current_step = 'wait_for_span', refusal_reason = $4, published_at = null, updated_at = now()
         where org_id = $1 and run_id = $2 and status <> 'cancelled'`,
        [run.orgId, run.runId, nextStatus, reason],
      );
      const outcome = nextStatus === "timed_out"
        ? { status: "timed_out" as const, run_id: run.runId, year: run.year, order_count: 0, revenue: "0.00", reason }
        : cancelledOutcome(run, reason);
      return { proceed: false, outcome };
    }
    await db.query(
      `update sales.reports
       set status = 'running', current_step = 'read_orders', progress = 20, updated_at = now()
       where org_id = $1 and run_id = $2 and status <> 'cancelled'`,
      [run.orgId, run.runId],
    );
    return { proceed: true, outcome: cancelledOutcome(run, "") };
  }, env.open);
}

// Named steps whose results the Workflow engine saves. A finished step is not
// run again. A failed step is retried, so each write is an upsert or an update
// of the same run id.
export async function runReportWorkflow(env: ReportWorkflowEnv, run: ReportRun, step: ReportStepApi): Promise<ReportOutcome> {
  if ((run.months ?? ONE_YEAR_MONTHS) > ONE_YEAR_MONTHS) {
    let decision: SpanPayload | null = null;
    let timedOut = false;
    try {
      const event = await step.waitForEvent<SpanPayload>("wait_for_span", {
        type: SPAN_EVENT,
        timeout: APPROVAL_TIMEOUT,
      });
      decision = event.payload;
    } catch (error) {
      if (!isTimeoutError(error)) throw error;
      timedOut = true;
    }
    const gate = await step.do("confirm_span", () => spanGate(env, run, decision, timedOut));
    if (!gate.proceed) return gate.outcome;
  }

  const rollup = await step.do("read_orders", () => readYearInPages(env, run));
  const summary =     await step.do("compute_totals", async () => {
    await touchStep(env, run, "compute_totals", "running", 60);
    return toSummary(rollup, run.year);
  });
  await step.do("save_report", () => saveSummary(env, run, summary));

  let approval: ApprovalPayload | null = null;
  let timedOut = false;
  try {
    const event = await step.waitForEvent<ApprovalPayload>("wait_for_approval", {
      type: APPROVAL_EVENT,
      timeout: APPROVAL_TIMEOUT,
    });
    approval = event.payload;
  } catch (error) {
    if (!isTimeoutError(error)) throw error;
    timedOut = true;
  }

  return step.do("publish", () => finishReport(env, run, summary, approval, timedOut));
}
