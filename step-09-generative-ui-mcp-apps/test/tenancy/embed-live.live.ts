import { describe, expect, it } from "vitest";
import { openPg } from "../../src/db";
import { addPolicyDocument, productsWithDescriptions, writeProductEmbeddings } from "../../src/policy";
import {
  DEDICATED_ORG_ID,
  DEDICATED_POLICIES,
  EXTRA_SHARED_ORG_IDS,
  SHARED_ORG_ID,
  SHARED_POLICIES,
  type PolicyDocument,
} from "../../src/policy-text";
import type { RequestTenant } from "../../src/tenant";
import { loadLocalEnv } from "../../scripts/load-local-env.mjs";
import { embedWithToken } from "../../scripts/workers-ai.mjs";

// The question and the passages must be embedded with the same model.
// bge-m3 here is the same model the Worker's AI binding uses for a question.
loadLocalEnv();
process.env.EMBED_DEBUG = "1";

function required(name: string): string {
  const value = (process.env[name] || "").trim();
  if (!value || value.includes("password@") || value.includes("REPLACE")) {
    throw new Error(name + " must be set in the process environment");
  }
  return value;
}

const token = required("WORKERS_AI_API_TOKEN");
const ai = {
  async run(_model: string, input: { text: string[] }) {
    return { data: await embedWithToken(token, input.text) };
  },
};

function context(orgId: string, connectionString: string, tier: RequestTenant["tier"]): RequestTenant {
  return {
    orgId,
    userId: "embed-script",
    role: "admin",
    tier,
    connectionString,
    binding: tier === "dedicated" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE",
    requestId: "embed",
  };
}

async function loadCompany(orgId: string, connectionString: string, tier: RequestTenant["tier"], documents: PolicyDocument[]) {
  const ctx = context(orgId, connectionString, tier);
  for (const document of documents) {
    const saved = await addPolicyDocument(ctx, { AI: ai }, document);
    if (!saved.ok) throw new Error(saved.message);
    console.log(tier, document.document_id, saved.rules, "rules");
  }
  const products = await productsWithDescriptions(ctx, openPg);
  if (products.length === 0) {
    console.log(tier, "no product descriptions");
    return;
  }
  const vectors = await embedWithToken(token, products.map((product) => product.description));
  await writeProductEmbeddings(
    ctx,
    products.map((product, index) => ({ product_id: product.product_id, embedding: vectors[index] })),
    openPg,
  );
  console.log(tier, "product embeddings", products.length);
}

describe("load embeddings into the step 08 branches", () => {
  it("embeds both companies with bge-m3", async () => {
    const sharedUrl = required("APP_DATABASE_URL");
    const dedicatedUrl = required("DEDICATED_APP_DATABASE_URL");
    await loadCompany(SHARED_ORG_ID, sharedUrl, "shared", SHARED_POLICIES);
    for (const orgId of EXTRA_SHARED_ORG_IDS) {
      await loadCompany(orgId, sharedUrl, "shared", SHARED_POLICIES);
    }
    await loadCompany(DEDICATED_ORG_ID, dedicatedUrl, "dedicated", DEDICATED_POLICIES);
    expect(EXTRA_SHARED_ORG_IDS.length).toBeGreaterThanOrEqual(0);
  }, 180000);
});
