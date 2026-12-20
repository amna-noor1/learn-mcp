import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { readYearInPages, runReportWorkflow, type ReportRun, type ReportStepApi } from "../../src/report-job";
import { approveReport, getReportStatus, startSalesReport, type ReportWorkflowBinding } from "../../src/report-tools";
import { takeWriteSlot } from "../../src/user-state";
import {
  ORG_A,
  ORG_B,
  SHARED_URL,
  USER_A,
  authDb,
  createSalesDb,
  migrateSales,
  openMapped,
  requestFor,
  seedAuth,
} from "./harness";
import { memoryUserStateBinding } from "./memory-do";

const MEMBER = "userMemberA1";
const RUN = "11111111-1111-4111-8111-111111111111";

class StepMemory implements ReportStepApi {
  saved = new Map<string, unknown>();
  attempts = new Map<string, number>();
  failOnce = new Set<string>();
  timeout = false;
  approval: { approverUserId: string } | null = null;
  beforeApproval: (() => Promise<void> | void) | null = null;

  async do<T>(name: string, callback: () => Promise<T>): Promise<T> {
    if (this.saved.has(name)) return this.saved.get(name) as T;
    this.attempts.set(name, (this.attempts.get(name) ?? 0) + 1);
    if (this.failOnce.delete(name)) {
      await callback();
      throw new Error(`injected ${name} failure`);
    }
    const value = await callback();
    this.saved.set(name, value);
    return value;
  }

  async waitForEvent<T>(_name: string, _options: { type: string; timeout?: string | number }): Promise<{ payload: T; type: string }> {
    if (this.timeout) throw Object.assign(new Error("The approval wait timed out."), { name: "TimeoutError" });
    if (this.beforeApproval) await this.beforeApproval();
    if (!this.approval) throw new Error("no approval queued");
    return { type: "report-approval", payload: this.approval as T };
  }
}

function binding(state: { gets: string[]; sends: string[]; status: { status: string; error?: { message: string }; output?: unknown } }): ReportWorkflowBinding {
  return {
    async create(options) {
      return { id: options.id };
    },
    async get(id) {
      state.gets.push(id);
      return {
        async status() {
          return state.status;
        },
        async sendEvent() {
          state.sends.push(id);
        },
        async terminate() {
          state.sends.push("terminate:" + id);
        },
      };
    },
  };
}

describe("sales report workflow", () => {
  const databases = new Map<string, PGlite>();
  const open = openMapped(databases);
  const { raw, d1 } = authDb();
  let shared: PGlite;

  const envBase = () => ({
    HYPERDRIVE: { connectionString: SHARED_URL },
    DB: d1,
    open,
    USER_STATE: memoryUserStateBinding(),
  });

  beforeAll(async () => {
    shared = createSalesDb();
    await migrateSales(shared);
    await shared.query(
      `insert into sales.categories (org_id, name)
       select $1, name from sales.categories where org_id = 'demo'`,
      [ORG_A],
    );
    await shared.query(
      `insert into sales.customers (org_id, name, email, city)
       select $1, name, email, city from sales.customers where org_id = 'demo'`,
      [ORG_A],
    );
    await shared.query(
      `insert into sales.products (org_id, name, category_id, unit_price, description)
       select $1, p.name, c2.category_id, p.unit_price, p.description
       from sales.products p
       join sales.categories c1 on c1.org_id = p.org_id and c1.category_id = p.category_id
       join sales.categories c2 on c2.org_id = $1 and c2.name = c1.name
       where p.org_id = 'demo'`,
      [ORG_A],
    );
    const customer = await shared.query<{ customer_id: number }>(
      "select customer_id from sales.customers where org_id = $1 order by name limit 1",
      [ORG_A],
    );
    const product = await shared.query<{ product_id: number; unit_price: string }>(
      "select product_id, unit_price from sales.products where org_id = $1 order by name limit 1",
      [ORG_A],
    );
    const customerId = Number(customer.rows[0].customer_id);
    const productId = Number(product.rows[0].product_id);
    const price = product.rows[0].unit_price;
    for (let index = 0; index < 3; index += 1) {
      const orderId = 7000 + index;
      await shared.query(
        "insert into sales.orders (org_id, order_id, customer_id, order_date) values ($1, $2, $3, $4)",
        [ORG_A, orderId, customerId, `2026-0${index + 1}-10`],
      );
      await shared.query(
        "insert into sales.order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, $2, $3, 2, $4)",
        [ORG_A, orderId, productId, price],
      );
    }
    databases.set(SHARED_URL, shared);
    seedAuth(raw);
    const now = "2026-12-10T00:00:00.000Z";
    raw.prepare(`insert into "user" (id, name, email, emailVerified, createdAt, updatedAt) values (?, ?, ?, 1, ?, ?)`).run(
      MEMBER,
      "Member",
      "member@a.example",
      now,
      now,
    );
    raw.prepare(`insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)`).run(
      "memberRoleA",
      ORG_A,
      MEMBER,
      "member",
      now,
    );
  });

  afterAll(async () => {
    await shared.close();
  });

  function runFor(userId: string): ReportRun {
    return { orgId: ORG_A, userId, requestId: "request0001", year: 2026, runId: RUN };
  }

  async function insertQueued(userId: string, runId = RUN): Promise<void> {
    await shared.query(
      `insert into sales.reports (org_id, run_id, user_id, year, status, current_step)
       values ($1, $2, $3, 2026, 'queued', 'queued')
       on conflict (org_id, run_id) do update set status = 'queued', current_step = 'queued', published_at = null, refusal_reason = null`,
      [ORG_A, runId, userId],
    );
  }

  it("retries a failed save without reading the year again or duplicating the report", async () => {
    await insertQueued(MEMBER);
    const steps = new StepMemory();
    steps.failOnce.add("save_report");
    steps.approval = { approverUserId: USER_A };
    const env = envBase();
    await expect(runReportWorkflow(env, runFor(MEMBER), steps)).rejects.toThrow(/injected save_report/);
    expect(steps.attempts.get("read_orders")).toBe(1);
    const outcome = await runReportWorkflow(env, runFor(MEMBER), steps);
    expect(outcome.status).toBe("published");
    expect(steps.attempts.get("read_orders")).toBe(1);
    expect(steps.attempts.get("save_report")).toBe(2);
    const rows = await shared.query<{ status: string; published_at: string | null }>(
      "select status, published_at from sales.reports where org_id = $1 and run_id = $2",
      [ORG_A, RUN],
    );
    expect(rows.rows).toHaveLength(1);
    expect(String(rows.rows[0].status)).toBe("published");
  });

  it("reads the year in pages", async () => {
    await insertQueued(MEMBER);
    const rollup = await readYearInPages(envBase(), runFor(MEMBER), 1);
    expect(rollup.pages).toBe(3);
    expect(rollup.orders).toBe(3);
    expect(rollup.revenueCents).toBeGreaterThan(0);
  });

  it("refuses another company's status and approval", async () => {
    const state = { gets: [] as string[], sends: [] as string[], status: { status: "running" } };
    const other = requestFor(ORG_B, "userBadmin01", "admin", "dedicated", SHARED_URL);
    const missing = await getReportStatus({ ...envBase(), SALES_REPORT: binding(state) }, other, RUN, open);
    expect("isError" in missing && missing.isError).toBe(true);
    expect(missing.content[0].text).toMatch(/not found/i);
    const denied = await approveReport({ ...envBase(), SALES_REPORT: binding(state) }, other, RUN, open);
    expect("isError" in denied && denied.isError).toBe(true);
    expect(state.gets).toEqual([]);
    expect(state.sends).toEqual([]);
  });

  it("refuses approval from a member who is not an admin", async () => {
    await shared.query(
      "update sales.reports set status = 'awaiting_approval', current_step = 'wait_for_approval' where org_id = $1 and run_id = $2",
      [ORG_A, RUN],
    );
    const state = { gets: [] as string[], sends: [] as string[], status: { status: "waiting" } };
    const member = requestFor(ORG_A, MEMBER, "member", "shared", SHARED_URL);
    const result = await approveReport({ ...envBase(), SALES_REPORT: binding(state) }, member, RUN, open);
    expect("isError" in result && result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/admin/i);
    expect(state.sends).toEqual([]);
  });

  it("does not publish when the approver is demoted before publish", async () => {
    await insertQueued(MEMBER);
    const steps = new StepMemory();
    steps.approval = { approverUserId: USER_A };
    steps.beforeApproval = () => {
      raw.prepare("update member set role = ? where userId = ? and organizationId = ?").run("member", USER_A, ORG_A);
    };
    const outcome = await runReportWorkflow(envBase(), runFor(MEMBER), steps);
    expect(outcome.status).toBe("refused");
    expect(outcome.reason).toMatch(/no longer an admin/);
    const rows = await shared.query<{ status: string; published_at: string | null }>(
      "select status, published_at from sales.reports where org_id = $1 and run_id = $2",
      [ORG_A, RUN],
    );
    expect(String(rows.rows[0].status)).toBe("refused");
    expect(rows.rows[0].published_at).toBeNull();
    raw.prepare("update member set role = ? where userId = ? and organizationId = ?").run("owner", USER_A, ORG_A);
  });

  it("records a timeout without publishing", async () => {
    await insertQueued(MEMBER);
    const steps = new StepMemory();
    steps.timeout = true;
    const outcome = await runReportWorkflow(envBase(), runFor(MEMBER), steps);
    expect(outcome.status).toBe("timed_out");
    const rows = await shared.query<{ status: string; published_at: string | null; refusal_reason: string | null }>(
      "select status, published_at, refusal_reason from sales.reports where org_id = $1 and run_id = $2",
      [ORG_A, RUN],
    );
    expect(String(rows.rows[0].status)).toBe("timed_out");
    expect(rows.rows[0].published_at).toBeNull();
    expect(String(rows.rows[0].refusal_reason)).toMatch(/not published/);
  });

  it("keeps a finished status small and explains a failed step", async () => {
    await insertQueued(MEMBER);
    const steps = new StepMemory();
    steps.approval = { approverUserId: USER_A };
    await runReportWorkflow(envBase(), runFor(MEMBER), steps);
    const state = { gets: [] as string[], sends: [] as string[], status: { status: "complete", output: { pages: ["should-not-leak"] } } };
    const owner = requestFor(ORG_A, USER_A, "owner", "shared", SHARED_URL);
    const done = await getReportStatus({ ...envBase(), SALES_REPORT: binding(state) }, owner, RUN, open);
    const packed = JSON.stringify(done.structuredContent);
    expect(packed.length).toBeLessThan(2500);
    expect(packed).not.toMatch(/should-not-leak|order_id|line_total/);
    expect(done.structuredContent).toMatchObject({ status: "published", published: true });
    const summary = (done.structuredContent as { summary: { by_product: unknown[] } }).summary;
    expect(summary.by_product.length).toBeLessThanOrEqual(8);

    await shared.query(
      "update sales.reports set status = 'running', current_step = 'read_orders' where org_id = $1 and run_id = $2",
      [ORG_A, RUN],
    );
    const failedState = {
      gets: [] as string[],
      sends: [] as string[],
      status: { status: "errored", error: { message: "Neon timeout postgres://stockroom_app:secret@db.example/neondb" }, output: { pages: [1, 2, 3] } },
    };
    const failed = await getReportStatus({ ...envBase(), SALES_REPORT: binding(failedState) }, owner, RUN, open);
    const failedText = failed.content[0].text;
    expect(failedText).toMatch(/read_orders/);
    expect(failedText).toMatch(/Start a new report/);
    expect(failedText).not.toMatch(/postgres:\/\//);
    expect(JSON.stringify(failed.structuredContent)).not.toMatch(/"pages"/);
    expect((failed.structuredContent as { summary: null }).summary).toBeNull();
  });

  it("returns a run id immediately and rate-limits a further write", async () => {
    const state = { gets: [] as string[], sends: [] as string[], status: { status: "queued" } };
    const owner = requestFor(ORG_A, USER_A, "owner", "shared", SHARED_URL);
    const env = { ...envBase(), SALES_REPORT: binding(state) };
    const started = await startSalesReport(env, owner, 2026, open);
    expect("isError" in started).toBe(false);
    const runId = String((started.structuredContent as { run_id: string }).run_id);
    expect(runId).toMatch(/^[0-9a-f-]{36}$/);
    const row = await shared.query<{ status: string }>("select status from sales.reports where org_id = $1 and run_id = $2", [ORG_A, runId]);
    expect(String(row.rows[0].status)).toBe("queued");
    for (let i = 0; i < 20; i += 1) await takeWriteSlot(env, owner);
    const limited = await startSalesReport(env, owner, 2026, open);
    expect("isError" in limited && limited.isError).toBe(true);
    expect(limited.content[0].text).toMatch(/write limit/i);
  });
});
