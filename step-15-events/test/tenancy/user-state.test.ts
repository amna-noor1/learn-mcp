import { afterAll, describe, expect, it } from "vitest";
import { submitDraft } from "../../src/draft-tools";
import { UserState, rateLimitMessage, userStateStub, WRITE_LIMIT } from "../../src/user-state";
import { createSalesDb, insertCustomer, migrateSales, openMapped, requestFor, SHARED_URL } from "./harness";
import { memoryContext, memoryStorage, memoryUserStateBinding } from "./memory-do";

const HOSTILE = "<img src=x onerror=alert(1)>";

function freshState(): UserState {
  return new UserState(memoryContext() as never, {} as never);
}

describe("UserState object names", () => {
  it("gives two companies different objects for the same user id", async () => {
    const binding = memoryUserStateBinding();
    const env = { USER_STATE: binding };
    const left = userStateStub(env, { orgId: "companyA", userId: "sameUser" });
    const right = userStateStub(env, { orgId: "companyB", userId: "sameUser" });
    expect(left).not.toBe(right);
    expect(binding.names).toEqual(["org:companyA:user:sameUser", "org:companyB:user:sameUser"]);
    await left.addToDraft({ customer_name: "Left", product_name: HOSTILE, quantity: 1 });
    expect((await right.viewDraft()).lines).toEqual([]);
    expect((await left.viewDraft()).lines[0]?.product_name).toBe(HOSTILE);
  });
});

describe("draft storage", () => {
  it("keeps the draft across later calls and keeps hostile text as text", async () => {
    const binding = memoryUserStateBinding();
    const env = { USER_STATE: binding };
    const who = { orgId: "draftOrg01", userId: "draftUser01" };
    const first = userStateStub(env, who);
    await first.addToDraft({ customer_name: HOSTILE, product_name: "Pen", quantity: 2 });
    const second = userStateStub(env, who);
    const view = await second.viewDraft();
    expect(second).toBe(first);
    expect(view.customer_name).toBe(HOSTILE);
    expect(view.lines).toEqual([{ product_name: "Pen", quantity: 2 }]);
    expect(JSON.stringify(view)).toContain(HOSTILE);
  });
});

describe("write rate limit", () => {
  it("lets only 20 simultaneous calls through and names the wait", async () => {
    const state = freshState();
    const now = 1_700_000_000_000;
    const results = await Promise.all(Array.from({ length: 25 }, () => state.consumeWrite(now)));
    const allowed = results.filter((result) => result.allowed);
    const denied = results.find((result) => !result.allowed);
    expect(allowed).toHaveLength(WRITE_LIMIT);
    expect(denied).toBeTruthy();
    const message = rateLimitMessage(denied?.retryAfterSeconds ?? 0);
    expect(message).toContain("The write limit is reached.");
    expect(message).toContain("seconds");
    expect(message).toContain("Retrying sooner will not work.");
    expect(denied?.retryAfterSeconds).toBeGreaterThan(0);
  });
});

describe("draft alarm", () => {
  it("clears a draft that has not been touched for 24 hours", async () => {
    const storage = memoryStorage();
    const state = new UserState({ storage } as never, {} as never);
    await state.addToDraft({ customer_name: "Ada", product_name: "Pen", quantity: 1 });
    const draft = await storage.get<{ updatedAt: number }>("draft");
    if (!draft) throw new Error("draft was not stored");
    draft.updatedAt = Date.now() - 25 * 60 * 60 * 1000;
    await storage.put("draft", draft);
    await state.alarm();
    expect((await state.viewDraft()).lines).toEqual([]);
    expect(await storage.getAlarm()).toBeNull();
  });

  it("does not set another alarm when there is no draft", async () => {
    const storage = memoryStorage();
    const state = new UserState({ storage } as never, {} as never);
    await storage.setAlarm(Date.now() + 60_000);
    await state.alarm();
    expect(await storage.getAlarm()).toBeNull();
    await state.alarm();
    expect(await storage.getAlarm()).toBeNull();
  });
});

describe("submit_draft retry", () => {
  const databases = new Map<string, ReturnType<typeof createSalesDb>>();

  afterAll(async () => {
    await Promise.all([...databases.values()].map((db) => db.close()));
  });

  it("saves the order once when the draft clear fails and the call is retried", async () => {
    const db = createSalesDb();
    databases.set(SHARED_URL, db);
    await migrateSales(db);
    const orgId = "submitOrg01";
    const userId = "submitUser1";
    const category = await db.query(
      "insert into sales.categories (org_id, name) values ($1, 'Stationery') returning category_id",
      [orgId],
    );
    const categoryId = Number((category.rows[0] as { category_id: unknown }).category_id);
    await db.query(
      "insert into sales.products (org_id, name, category_id, unit_price) values ($1, 'Pen', $2, 25)",
      [orgId, categoryId],
    );
    await insertCustomer(db, orgId, "Buyer", "buyer-submit@example.com");
    const env = { USER_STATE: memoryUserStateBinding() };
    const who = requestFor(orgId, userId, "member", "shared", SHARED_URL);
    const stub = userStateStub(env, who);
    await stub.addToDraft({ customer_name: "Buyer", product_name: "Pen", quantity: 2 });
    const original = stub.completeSubmit.bind(stub);
    let failed = false;
    stub.completeSubmit = async (order) => {
      if (!failed) {
        failed = true;
        throw new Error("draft clear failed");
      }
      return original(order);
    };
    const open = openMapped(databases);
    const first = await submitDraft(env, who, open);
    expect("isError" in first && first.isError).toBe(true);
    expect(JSON.stringify(first.content)).toContain("will not create a second order");
    const second = await submitDraft(env, who, open);
    expect("isError" in second).toBe(false);
    const text = JSON.stringify(second.content);
    expect(text).toContain("Already saved");
    const count = await db.query("select count(*)::int as n from sales.orders where org_id = $1", [orgId]);
    expect(Number((count.rows[0] as { n: unknown }).n)).toBe(1);
    const again = await submitDraft(env, who, open);
    const after = await db.query("select count(*)::int as n from sales.orders where org_id = $1", [orgId]);
    expect(Number((after.rows[0] as { n: unknown }).n)).toBe(1);
    expect(JSON.stringify(again.structuredContent)).toContain("order_id");
  });
});
