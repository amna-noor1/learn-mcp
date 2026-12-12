import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../../src/db";
import type { AiBinding } from "../../src/embed";
import { testEmbed, vectorLiteral } from "../../src/embed";
import { addPolicyDocument, nearestPassages, writeProductEmbeddings } from "../../src/policy";
import { DEDICATED_POLICIES, PRODUCT_DESCRIPTIONS, SHARED_POLICIES } from "../../src/policy-text";
import { loadLocalEnv } from "../../scripts/load-local-env.mjs";
import { embedWithToken } from "../../scripts/workers-ai.mjs";
import { createSalesDb, migrateSales, openMapped, requestFor } from "./harness";

type Question = { question: string; document?: string; line?: number; abstain?: boolean };
type Company = { id: string; orgId: string; questions: Question[] };

const retrieval = JSON.parse(fs.readFileSync(path.join(process.cwd(), "evals", "retrieval.json"), "utf8")) as {
  companies: Company[];
};
const baseline = JSON.parse(fs.readFileSync(path.join(process.cwd(), "evals", "baseline.json"), "utf8")) as {
  foundInTop3: number;
  abstention: number;
  answerableReturned: number;
};
const productCodes = JSON.parse(fs.readFileSync(path.join(process.cwd(), "evals", "product-codes.json"), "utf8")) as {
  questions: { question: string; name: string }[];
};

const workers = process.env.STOCKROOM_EMBEDDER === "workers";
const URL = "postgres://eval.invalid/stockroom";

function aiFromToken(token: string): AiBinding {
  return {
    async run(_model, input) {
      const data = await embedWithToken(token, input.text);
      return { data };
    },
  };
}

describe("retrieval question set", () => {
  const databases = new Map<string, ReturnType<typeof createSalesDb>>();
  const open = openMapped(databases);
  const env: { STOCKROOM_EMBEDDER?: "test"; AI?: AiBinding } = workers ? {} : { STOCKROOM_EMBEDDER: "test" };
  const report: string[] = [];

  beforeAll(async () => {
    if (workers) {
      loadLocalEnv();
      const token = process.env.WORKERS_AI_API_TOKEN || "";
      if (!token) throw new Error("WORKERS_AI_API_TOKEN must be set in the process environment");
      env.AI = aiFromToken(token);
    }
    const db = createSalesDb();
    await migrateSales(db);
    databases.set(URL, db);
    for (const company of retrieval.companies) {
      const who = requestFor(company.orgId, "evalUser0001", "admin", "shared", URL);
      const documents = company.id === "dedicated" ? DEDICATED_POLICIES : SHARED_POLICIES;
      for (const document of documents) {
        const saved = await addPolicyDocument(who, env, document, open);
        if (!saved.ok) throw new Error(saved.message);
      }
    }
    const shared = retrieval.companies[0];
    const who = requestFor(shared.orgId, "evalUser0001", "admin", "shared", URL);
    // Catalog rows are loaded as the database owner. stockroom_app may only read them
    // and update description_embedding, which is the same grant the Worker has.
    const inserted = await db.query(
      `insert into sales.categories (org_id, name) values ($1, 'General') returning category_id`,
      [shared.orgId],
    );
    const category = Number((inserted.rows[0] as { category_id: unknown }).category_id);
    for (const product of PRODUCT_DESCRIPTIONS) {
      await db.query(
        `insert into sales.products (org_id, name, category_id, unit_price, description)
         values ($1, $2, $3, 1, $4)`,
        [shared.orgId, product.name, category, product.description],
      );
    }
    const rows = await forTenant(who.connectionString, who.orgId, async (db) => {
      const result = await db.query(
        `select product_id, description from sales.products where org_id = $1 and description is not null`,
        [who.orgId],
      );
      return result.rows;
    }, open);
    const descriptions = rows.map((row) => String(row.description));
    const embeddings = workers
      ? ((await env.AI!.run("@cf/baai/bge-m3", { text: descriptions })) as { data: number[][] }).data
      : descriptions.map((description) => testEmbed(description));
    await writeProductEmbeddings(
      who,
      rows.map((row, index) => ({ product_id: Number(row.product_id), embedding: embeddings[index] })),
      open,
    );
  }, 180000);

  it("keeps found-in-top-3 and abstention at or above the baseline", async () => {
    let answerable = 0;
    let found = 0;
    let returned = 0;
    let offTopic = 0;
    let abstained = 0;
    for (const company of retrieval.companies) {
      const who = requestFor(company.orgId, "evalUser0001", "admin", "shared", URL);
      for (const item of company.questions) {
        const nearest = await nearestPassages(who, env, item.question, open);
        const hit = nearest.passages.find((passage) => passage.document === item.document && passage.line === item.line);
        const best = nearest.passages[0];
        const above = nearest.passages.filter((passage) => passage.similarity >= nearest.threshold);
        if (item.abstain) {
          offTopic += 1;
          const didAbstain = above.length === 0;
          if (didAbstain) abstained += 1;
          report.push(
            `${company.id} abstain ${didAbstain ? "ok" : "MISS"} best=${best ? best.similarity : "none"} ${item.question}`,
          );
        } else {
          answerable += 1;
          if (hit) found += 1;
          if (hit && hit.similarity >= nearest.threshold) returned += 1;
          report.push(
            `${company.id} ${hit ? "hit" : "MISS"} returned=${hit && hit.similarity >= nearest.threshold ? "yes" : "no"} top=${best?.document}:${best?.line}:${best?.similarity} expected=${item.document}:${item.line}`,
          );
        }
      }
    }
    const foundInTop3 = answerable === 0 ? 0 : found / answerable;
    const abstention = offTopic === 0 ? 0 : abstained / offTopic;
    const answerableReturned = answerable === 0 ? 0 : returned / answerable;
    const shared = requestFor(retrieval.companies[0].orgId, "evalUser0001", "admin", "shared", URL);
    let semanticHits = 0;
    let keywordHits = 0;
    for (const item of productCodes.questions) {
      const questionVector = workers
        ? ((await env.AI!.run("@cf/baai/bge-m3", { text: [item.question] })) as { data: number[][] }).data[0]
        : testEmbed(item.question);
      const products = await forTenant(shared.connectionString, shared.orgId, async (db) => {
        const meaning = await db.query(
          `select name, (1 - (description_embedding <=> $2::vector)) as similarity
           from sales.products
           where org_id = $1 and description_embedding is not null
           order by description_embedding <=> $2::vector
           limit 3`,
          [shared.orgId, vectorLiteral(questionVector)],
        );
        const words = await db.query(
          `select name from sales.products where org_id = $1 and description ilike $2`,
          [shared.orgId, "%" + item.question + "%"],
        );
        return { meaning: meaning.rows, words: words.rows };
      }, open);
      const semantic = products.meaning.some((row) => String(row.name) === item.name);
      const keyword = products.words.some((row) => String(row.name) === item.name);
      if (semantic) semanticHits += 1;
      if (keyword) keywordHits += 1;
      report.push(`product ${item.question} semantic=${semantic} keyword=${keyword}`);
    }
    console.log(
      [
        `mode=${workers ? "workers" : "test"}`,
        `found-in-top-3=${foundInTop3}`,
        `abstention=${abstention}`,
        `answerable-returned=${answerableReturned}`,
        `product-codes semantic=${semanticHits}/3 keyword=${keywordHits}/3`,
        ...report,
      ].join("\n"),
    );
    expect(foundInTop3).toBeGreaterThanOrEqual(baseline.foundInTop3);
    expect(abstention).toBeGreaterThanOrEqual(baseline.abstention);
    expect(answerableReturned).toBeGreaterThanOrEqual(baseline.answerableReturned);
  }, 180000);
});
