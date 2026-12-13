import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { runReportWorkflow, type ReportRun, type ReportStepApi } from "../../src/report-job";
import { type ReportWorkflowBinding } from "../../src/report-tools";
import {
  TASK_NOT_FOUND,
  cancelTask,
  getTask,
  mapTaskStatus,
  updateTask,
} from "../../src/tasks";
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
} from "./harness";
import { memoryUserStateBinding } from "./memory-do";

const MEMBER = "userMemberA1";
const RUN = "22222222-2222-4222-8222-222222222222";
const MISSING = "00000000-0000-4000-8000-000000000000";

class StepMemory implements ReportStepApi {
  approval: { approverUserId: string } | null = null;
  span: { userId: string; confirm: boolean } | null = null;
  timeout = false;
  async do<T>(_name: string, callback: () => Promise<T>): Promise<T> {
    return callback();
  }
  async waitForEvent<T>(name: string, _options: { type: string; timeout?: string | number }): Promise<{ payload: T; type: string }> {
    if (this.timeout) throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    if (name === "wait_for_span") {
      if (!this.span) throw new Error("no span answer");
      return { type: "report-span-confirm", payload: this.span as T };
    }
    if (!this.approval) throw new Error("no approval queued");
    return { type: "report-approval", payload: this.approval as T };
  }
}

function binding(state: {
  gets: string[];
  sends: string[];
  terminated: string[];
  status: { status: string; error?: { message: string } };
}): ReportWorkflowBinding {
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
        async sendEvent(event) {
          state.sends.push(event.type);
        },
        async terminate() {
          state.terminated.push(id);
          state.status = { status: "terminated" };
        },
      };
    },
  };
}

describe("report tasks", () => {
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
    databases.set(SHARED_URL, shared);
    const now = "2026-12-13T00:00:00.000Z";
    raw.prepare(`insert into "user" (id, name, email, emailVerified, createdAt, updatedAt) values (?, ?, ?, 1, ?, ?)`).run(
      MEMBER,
      "Member",
      "member-task@a.example",
      now,
      now,
    );
    raw.prepare(`insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)`).run(
      "memberRoleTask",
      ORG_A,
      MEMBER,
      "member",
      now,
    );
  });

  afterAll(async () => {
    await shared.close();
  });

  async function insertReport(status: string, step: string, userId = USER_A, months = 12): Promise<void> {
    await shared.query(
      `insert into sales.reports (org_id, run_id, user_id, year, months, status, current_step, progress, summary)
       values ($1, $2, $3, 2026, $4, $5, $6, 35, $7::jsonb)
       on conflict (org_id, run_id) do update
         set status = excluded.status, current_step = excluded.current_step, user_id = excluded.user_id,
             months = excluded.months, published_at = null, refusal_reason = null, progress = 35`,
      [
        ORG_A,
        RUN,
        userId,
        months,
        status,
        step,
        JSON.stringify({
          year: 2026,
          pages_read: 1,
          order_count: 3,
          revenue: "30.00",
          by_month: [{ month: "2026-01", orders: 1, revenue: "10.00" }],
          by_product: [{ product: "Pen", units: 2, revenue: "10.00" }],
          by_customer: [{ customer: "Ada", orders: 1, revenue: "10.00" }],
        }),
      ],
    );
  }

  it("maps workflow states, including a failed run with a reason", () => {
    expect(mapTaskStatus("running", "running", "read_orders")).toBe("working");
    expect(mapTaskStatus("waiting", "awaiting_confirmation", "wait_for_span")).toBe("input_required");
    expect(mapTaskStatus("waiting", "awaiting_approval", "wait_for_approval")).toBe("input_required");
    expect(mapTaskStatus("complete", "published", "publish")).toBe("completed");
    expect(mapTaskStatus("errored", "running", "read_orders")).toBe("failed");
    expect(mapTaskStatus("terminated", "running", "read_orders")).toBe("cancelled");
    expect(mapTaskStatus("complete", "timed_out", "publish")).toBe("failed");
    expect(mapTaskStatus("complete", "refused", "publish")).toBe("failed");
  });

  it("answers another company the same as a missing task", async () => {
    await insertReport("running", "read_orders");
    const state = { gets: [] as string[], sends: [] as string[], terminated: [] as string[], status: { status: "running" } };
    const env = { ...envBase(), SALES_REPORT: binding(state) };
    const owner = requestFor(ORG_A, USER_A, "owner", "shared", SHARED_URL);
    const other = requestFor(ORG_B, "userBadmin01", "admin", "dedicated", SHARED_URL);
    const missing = await getTask(env, owner, MISSING, open);
    const foreign = await getTask(env, other, RUN, open);
    expect(foreign).toEqual(missing);
    expect(foreign.found).toBe(false);
    const missingUpdate = await updateTask(env, owner, MISSING, { confirm_span: { action: "accept", content: { confirm: true } } }, open);
    const foreignUpdate = await updateTask(env, other, RUN, { confirm_span: { action: "accept", content: { confirm: true } } }, open);
    expect(foreignUpdate).toEqual(missingUpdate);
    expect(missingUpdate).toEqual({ ok: false, sameAsMissing: true });
    const missingCancel = await cancelTask(env, owner, MISSING, open);
    const foreignCancel = await cancelTask(env, other, RUN, open);
    expect(foreignCancel).toEqual(missingCancel);
    expect(state.gets).not.toContain(RUN);
    expect(state.terminated).toEqual([]);
    expect(TASK_NOT_FOUND).toMatch(/not found/i);
  });

  it("derives the same status from the workflow instance on two worker copies", async () => {
    await insertReport("running", "read_orders");
    const state = {
      gets: [] as string[],
      sends: [] as string[],
      terminated: [] as string[],
      status: { status: "running" } as { status: string; error?: { message: string } },
    };
    const owner = requestFor(ORG_A, USER_A, "owner", "shared", SHARED_URL);
    const copyA = { ...envBase(), SALES_REPORT: binding(state) };
    const copyB = { ...envBase(), SALES_REPORT: binding(state) };
    const first = await getTask(copyA, owner, RUN, open);
    const second = await getTask(copyB, owner, RUN, open);
    expect(first).toEqual(second);
    expect(first.found && first.task.status).toBe("working");
    expect(first.found && first.task.statusMessage).toMatch(/Reading orders \(35%\)/);

    state.status = { status: "errored", error: { message: "read_orders failed postgres://stockroom_app:secret@db.example/neondb" } };
    await shared.query(
      "update sales.reports set status = 'running', current_step = 'read_orders' where org_id = $1 and run_id = $2",
      [ORG_A, RUN],
    );
    const failed = await getTask(copyA, owner, RUN, open);
    expect(failed.found && failed.task.status).toBe("failed");
    const packed = JSON.stringify(failed.found && failed.task);
    expect(packed).toMatch(/read_orders failed/);
    expect(packed).not.toMatch(/postgres:\/\//);
    expect(packed).not.toMatch(/secret@/);
  });

  it("keeps a completed task result small", async () => {
    await insertReport("published", "publish");
    const state = { gets: [] as string[], sends: [] as string[], terminated: [] as string[], status: { status: "complete", output: { pages: ["raw-page"] } } };
    const owner = requestFor(ORG_A, USER_A, "owner", "shared", SHARED_URL);
    const done = await getTask({ ...envBase(), SALES_REPORT: binding(state) }, owner, RUN, open);
    expect(done.found && done.task.status).toBe("completed");
    const result = done.found ? (done.task.result as { structuredContent: { summary: { by_product: unknown[] } } }) : null;
    const packed = JSON.stringify(result);
    expect(packed.length).toBeLessThan(2500);
    expect(packed).not.toMatch(/raw-page|line_total/);
    expect(result?.structuredContent.summary.by_product.length).toBeLessThanOrEqual(8);
  });

  it("cancels the workflow and does not publish", async () => {
    await insertReport("awaiting_approval", "wait_for_approval", MEMBER);
    const state = { gets: [] as string[], sends: [] as string[], terminated: [] as string[], status: { status: "waiting" } };
    const member = requestFor(ORG_A, MEMBER, "member", "shared", SHARED_URL);
    const env = { ...envBase(), SALES_REPORT: binding(state) };
    const cancelled = await cancelTask(env, member, RUN, open);
    expect(cancelled).toEqual({ ok: true });
    expect(state.terminated).toEqual([RUN]);
    const steps = new StepMemory();
    steps.approval = { approverUserId: USER_A };
    const run: ReportRun = { orgId: ORG_A, userId: MEMBER, requestId: "request0001", year: 2026, runId: RUN };
    const outcome = await runReportWorkflow(env, run, steps);
    expect(outcome.status).toBe("cancelled");
    const rows = await shared.query<{ status: string; published_at: string | null }>(
      "select status, published_at from sales.reports where org_id = $1 and run_id = $2",
      [ORG_A, RUN],
    );
    expect(String(rows.rows[0].status)).toBe("cancelled");
    expect(rows.rows[0].published_at).toBeNull();
  });

  it("cancels a large report when the starter is removed during input_required", async () => {
    await insertReport("awaiting_confirmation", "wait_for_span", MEMBER, 18);
    const state = { gets: [] as string[], sends: [] as string[], terminated: [] as string[], status: { status: "waiting" } };
    const member = requestFor(ORG_A, MEMBER, "member", "shared", SHARED_URL);
    const env = { ...envBase(), SALES_REPORT: binding(state) };
    raw.prepare("delete from member where userId = ? and organizationId = ?").run(MEMBER, ORG_A);
    const updated = await updateTask(
      env,
      member,
      RUN,
      { confirm_span: { action: "accept", content: { confirm: true } } },
      open,
    );
    expect(updated).toEqual({ ok: true });
    expect(state.sends).toEqual([]);
    expect(state.terminated).toEqual([RUN]);
    const task = await getTask(env, member, RUN, open);
    expect(task.found && task.task.status).toBe("cancelled");
    expect(String(task.found && task.task.statusMessage)).toMatch(/no longer a member/);
    const rows = await shared.query<{ status: string; published_at: string | null }>(
      "select status, published_at from sales.reports where org_id = $1 and run_id = $2",
      [ORG_A, RUN],
    );
    expect(String(rows.rows[0].status)).toBe("cancelled");
    expect(rows.rows[0].published_at).toBeNull();
    await shared.query(
      `update sales.reports set status = 'awaiting_confirmation', current_step = 'wait_for_span', refusal_reason = null
       where org_id = $1 and run_id = $2`,
      [ORG_A, RUN],
    );
    const steps = new StepMemory();
    steps.span = { userId: MEMBER, confirm: true };
    const outcome = await runReportWorkflow(
      env,
      { orgId: ORG_A, userId: MEMBER, requestId: "request0001", year: 2026, months: 18, runId: RUN },
      steps,
    );
    expect(outcome.status).toBe("cancelled");
    expect(outcome.reason).toMatch(/no longer a member/);
    const after = await shared.query<{ published_at: string | null }>(
      "select published_at from sales.reports where org_id = $1 and run_id = $2",
      [ORG_A, RUN],
    );
    expect(after.rows[0].published_at).toBeNull();
  });

  it("still rate-limits a write tool", async () => {
    const owner = requestFor(ORG_A, USER_A, "owner", "shared", SHARED_URL);
    const env = { ...envBase(), SALES_REPORT: binding({ gets: [], sends: [], terminated: [], status: { status: "running" } }) };
    for (let i = 0; i < 20; i += 1) await takeWriteSlot(env, owner);
    await insertReport("running", "read_orders");
    const limited = await cancelTask(env, owner, RUN, open);
    expect(limited.ok).toBe(false);
    if (!limited.ok && !limited.sameAsMissing) expect(limited.message).toMatch(/write limit/i);
  });
});
