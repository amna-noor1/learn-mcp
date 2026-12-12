import { beforeAll, describe, expect, it } from "vitest";
import { testEmbed } from "../../src/embed";
import { embedTexts } from "../../src/embed";
import {
  ABSTAIN_MESSAGE,
  MEMBER_MESSAGE,
  TOO_LARGE_MESSAGE,
  addPolicyDocument,
  searchSalesPolicy,
} from "../../src/policy";
import { registerPolicyTools } from "../../src/policy-tools";
import { forTenant } from "../../src/db";
import {
  DEDICATED_URL,
  ORG_A,
  ORG_B,
  SHARED_URL,
  USER_A,
  USER_B,
  createSalesDb,
  migrateSales,
  openMapped,
  requestFor,
} from "./harness";

const env = { STOCKROOM_EMBEDDER: "test" as const };

const alpha = {
  document_id: "discounts",
  title: "Discounts",
  body: "1. A salesperson may give a returning customer a discount of up to 15 percent. shared-only alpha rule.",
};

const beta = {
  document_id: "discounts",
  title: "Discounts",
  body: "1. A hidden dedicated-only beta rule that another company must never see.",
};

describe("policy search stays inside the company", () => {
  const databases = new Map<string, ReturnType<typeof createSalesDb>>();
  const open = openMapped(databases);

  beforeAll(async () => {
    const shared = createSalesDb();
    const dedicated = createSalesDb();
    await migrateSales(shared);
    await migrateSales(dedicated);
    databases.set(SHARED_URL, shared);
    databases.set(DEDICATED_URL, dedicated);
    const adminA = requestFor(ORG_A, USER_A, "admin", "shared", SHARED_URL);
    const adminB = requestFor(ORG_B, USER_B, "admin", "dedicated", DEDICATED_URL);
    const sharedDecoy = requestFor(ORG_B, USER_B, "admin", "shared", SHARED_URL);
    expect((await addPolicyDocument(adminA, env, alpha, open)).ok).toBe(true);
    expect((await addPolicyDocument(sharedDecoy, env, beta, open)).ok).toBe(true);
    expect((await addPolicyDocument(adminB, env, beta, open)).ok).toBe(true);
  }, 120000);

  it("does not return another company's passage", async () => {
    const companyA = requestFor(ORG_A, USER_A, "owner", "shared", SHARED_URL);
    const result = await searchSalesPolicy(companyA, env, "dedicated-only beta rule", open);
    const text = JSON.stringify(result);
    expect(text).not.toContain("beta");
    expect(text).not.toContain("dedicated-only");
    const own = await searchSalesPolicy(companyA, env, "shared-only alpha discount salesperson", open);
    expect(own.abstained).toBe(false);
    expect(own.passages[0]?.document).toBe("discounts");
    expect(own.passages[0]?.content).toContain("alpha");
    expect(JSON.stringify(own)).not.toContain("beta");
  });

  it("refuses add_policy_document for a member and keeps the old rows", async () => {
    const member = requestFor(ORG_A, USER_A, "member", "shared", SHARED_URL);
    const refused = await addPolicyDocument(member, env, {
      document_id: "credit",
      title: "Credit",
      body: "1. Members must not write this credit rule.",
    }, open);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.message).toBe(MEMBER_MESSAGE);
    const companyA = requestFor(ORG_A, USER_A, "owner", "shared", SHARED_URL);
    const rows = await forTenant(companyA.connectionString, companyA.orgId, async (db) => {
      const result = await db.query(
        `select document_id from sales.policy_documents where org_id = $1 and document_id = $2`,
        [companyA.orgId, "credit"],
      );
      return result.rows;
    }, open);
    expect(rows).toHaveLength(0);
  });

  it("refuses a document that is too large", async () => {
    const admin = requestFor(ORG_A, USER_A, "admin", "shared", SHARED_URL);
    const refused = await addPolicyDocument(admin, env, {
      document_id: "returns",
      title: "Returns",
      body: "1. " + "x".repeat(8000),
    }, open);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.message).toBe(TOO_LARGE_MESSAGE);
  });

  it("abstains when nothing is close", async () => {
    const companyA = requestFor(ORG_A, USER_A, "owner", "shared", SHARED_URL);
    const result = await searchSalesPolicy(companyA, env, "canteen menu friday", open);
    expect(result.abstained).toBe(true);
    expect(result.passages).toEqual([]);
    expect(result.message).toBe(ABSTAIN_MESSAGE);
  });

  it("gives a member the same refusal through the tool", async () => {
    const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>>();
    const member = requestFor(ORG_A, USER_A, "member", "shared", SHARED_URL);
    registerPolicyTools({
      registerTool(name: string, _config: unknown, handler: (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>) {
        tools.set(name, handler as (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: { text: string }[] }>);
      },
    } as never, env, member, open);
    const handler = tools.get("add_policy_document");
    expect(handler).toBeTruthy();
    const result = await handler!({
      document_id: "credit",
      title: "Credit",
      body: "1. Members must not write this credit rule.",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe(MEMBER_MESSAGE);
  });
});

describe("embeddings are 1024 numbers", () => {
  it("makes a 1024-long vector for every text", () => {
    for (const text of ["discount", "a returning customer", ""]) {
      expect(testEmbed(text)).toHaveLength(1024);
    }
  });

  it("rejects a vector of the wrong length", async () => {
    const ai = { async run() { return { data: [[1, 2, 3]] }; } };
    await expect(embedTexts(["hello"], { mode: "workers", ai })).rejects.toThrow(/1024/);
  });
});
