import { forTenant, safeMessage, type Connector } from "./db";
import {
  embedModeFrom,
  embedTexts,
  thresholdFor,
  vectorLiteral,
  type AiBinding,
  type EmbedMode,
} from "./embed";
import { isAdmin, type RequestTenant } from "./tenant";

export const MAX_DOCUMENT_CHARS = 8000;
export const MAX_RULES = 40;
export const TOP_K = 3;

export const ABSTAIN_MESSAGE =
  "The policies do not cover this. Tell the user that the company's policies do not cover the question. Do not guess a rule.";
export const MEMBER_MESSAGE = "Only an owner or admin can add a policy document.";
export const TOO_LARGE_MESSAGE = `This document is too large. The maximum is ${MAX_DOCUMENT_CHARS} characters.`;
export const TOO_MANY_MESSAGE = `This document has too many rules. The maximum is ${MAX_RULES}.`;
export const BAD_RULES_MESSAGE = "Each rule must be one numbered line, such as 1. The rule text.";

const DOCUMENT_ID = /^[a-z0-9-]{1,40}$/;

export type PolicyRule = { line: number; content: string };

export type PassageHit = {
  document: string;
  line: number;
  content: string;
  similarity: number;
};

export type PolicySearch = {
  abstained: boolean;
  threshold: number;
  passages: PassageHit[];
  message?: string;
};

export type ProductHit = {
  name: string;
  description: string;
  similarity: number;
  match: "meaning" | "words";
};

export type EmbedEnv = { AI?: AiBinding; STOCKROOM_EMBEDDER?: string };

export function splitRules(body: string): PolicyRule[] {
  const lines = body.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0);
  const rules: PolicyRule[] = [];
  const seen = new Set<number>();
  for (const line of lines) {
    const match = /^(\d+)[.)]\s+(\S.*)$/.exec(line);
    if (!match) throw new Error(BAD_RULES_MESSAGE);
    const number = Number(match[1]);
    if (!Number.isInteger(number) || number < 1 || seen.has(number)) throw new Error(BAD_RULES_MESSAGE);
    seen.add(number);
    rules.push({ line: number, content: match[2].trim() });
  }
  if (rules.length === 0) throw new Error(BAD_RULES_MESSAGE);
  if (rules.length > MAX_RULES) throw new Error(TOO_MANY_MESSAGE);
  return rules;
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

async function embedFor(env: EmbedEnv, texts: string[]): Promise<{ mode: EmbedMode; vectors: number[][] }> {
  const mode = embedModeFrom(env);
  const vectors = await embedTexts(texts, { mode, ai: env.AI });
  return { mode, vectors };
}

export async function nearestPassages(
  ctx: RequestTenant,
  env: EmbedEnv,
  question: string,
  open?: Connector,
): Promise<{ threshold: number; passages: PassageHit[] }> {
  const { mode, vectors } = await embedFor(env, [question]);
  const threshold = thresholdFor(mode);
  const literal = vectorLiteral(vectors[0]);
  const rows = await forTenant(ctx.connectionString, ctx.orgId, async (db) => {
    const result = await db.query(
      `select document_id, line, content, (1 - (embedding <=> $2::vector)) as similarity
       from sales.policy_passages
       where org_id = $1
       order by embedding <=> $2::vector
       limit 3`,
      [ctx.orgId, literal],
    );
    return result.rows;
  }, open);
  return {
    threshold,
    passages: rows.map((row) => ({
      document: String(row.document_id),
      line: Number(row.line),
      content: String(row.content),
      similarity: round4(Number(row.similarity)),
    })),
  };
}

export async function searchSalesPolicy(
  ctx: RequestTenant,
  env: EmbedEnv,
  question: string,
  open?: Connector,
): Promise<PolicySearch> {
  const nearest = await nearestPassages(ctx, env, question, open);
  const kept = nearest.passages.filter((passage) => passage.similarity >= nearest.threshold);
  if (kept.length === 0) {
    return { abstained: true, threshold: nearest.threshold, passages: [], message: ABSTAIN_MESSAGE };
  }
  return { abstained: false, threshold: nearest.threshold, passages: kept };
}

export async function findProducts(
  ctx: RequestTenant,
  env: EmbedEnv,
  question: string,
  open?: Connector,
): Promise<{ abstained: boolean; threshold: number; products: ProductHit[]; message?: string }> {
  const { mode, vectors } = await embedFor(env, [question]);
  const threshold = thresholdFor(mode);
  const literal = vectorLiteral(vectors[0]);
  const rows = await forTenant(ctx.connectionString, ctx.orgId, async (db) => {
    const result = await db.query(
      `select name, description, (1 - (description_embedding <=> $2::vector)) as similarity
       from sales.products
       where org_id = $1 and description_embedding is not null
       order by description_embedding <=> $2::vector
       limit 3`,
      [ctx.orgId, literal],
    );
    return result.rows;
  }, open);
  const products: ProductHit[] = rows
    .map((row) => ({
      name: String(row.name),
      description: String(row.description ?? ""),
      similarity: round4(Number(row.similarity)),
      match: "meaning" as const,
    }))
    .filter((product) => product.similarity >= threshold);
  if (products.length === 0) {
    return {
      abstained: true,
      threshold,
      products: [],
      message: "No product description is close enough. Tell the user the catalog does not show a match.",
    };
  }
  return { abstained: false, threshold, products };
}

export type AddPolicyInput = { document_id: string; title: string; body: string };

export async function addPolicyDocument(
  ctx: RequestTenant,
  env: EmbedEnv,
  input: AddPolicyInput,
  open?: Connector,
): Promise<{ ok: true; document: string; rules: number } | { ok: false; message: string }> {
  if (!isAdmin(ctx.role)) return { ok: false, message: MEMBER_MESSAGE };
  if (typeof input.document_id !== "string" || !DOCUMENT_ID.test(input.document_id)) {
    return { ok: false, message: "document_id must be 1 to 40 characters of letters, numbers and hyphens." };
  }
  if (input.title.trim().length === 0 || input.title.length > 120) {
    return { ok: false, message: "The title must be between 1 and 120 characters." };
  }
  if (input.body.length > MAX_DOCUMENT_CHARS) return { ok: false, message: TOO_LARGE_MESSAGE };
  let rules: PolicyRule[];
  try {
    rules = splitRules(input.body);
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : BAD_RULES_MESSAGE };
  }
  let vectors: number[][];
  try {
    vectors = (await embedFor(env, rules.map((rule) => rule.content))).vectors;
  } catch {
    return { ok: false, message: "Could not embed this document. Nothing was saved." };
  }
  try {
    await forTenant(ctx.connectionString, ctx.orgId, async (db) => {
      await db.query(
        `delete from sales.policy_passages where org_id = $1 and document_id = $2`,
        [ctx.orgId, input.document_id],
      );
      await db.query(
        `delete from sales.policy_documents where org_id = $1 and document_id = $2`,
        [ctx.orgId, input.document_id],
      );
      await db.query(
        `insert into sales.policy_documents (org_id, document_id, title, body)
         select tenant.org_id, $2, $3, $4
         from (select $1::text as org_id) as tenant
         where org_id = $1`,
        [ctx.orgId, input.document_id, input.title.trim(), input.body],
      );
      for (let i = 0; i < rules.length; i++) {
        await db.query(
          `insert into sales.policy_passages (org_id, document_id, line, content, embedding)
           select tenant.org_id, $2, $3, $4, $5::vector
           from (select $1::text as org_id) as tenant
           where org_id = $1`,
          [ctx.orgId, input.document_id, rules[i].line, rules[i].content, vectorLiteral(vectors[i])],
        );
      }
    }, open);
  } catch (error) {
    console.error("policy save failed");
    if (process.env.EMBED_DEBUG === "1") return { ok: false, message: safeMessage(error) };
    return { ok: false, message: "Could not save this document. The previous version was left unchanged." };
  }
  return { ok: true, document: input.document_id, rules: rules.length };
}

export async function productsWithDescriptions(
  ctx: RequestTenant,
  open?: Connector,
): Promise<{ product_id: number; name: string; description: string }[]> {
  const rows = await forTenant(ctx.connectionString, ctx.orgId, async (db) => {
    const result = await db.query(
      `select product_id, name, description
       from sales.products
       where org_id = $1 and description is not null
       order by name`,
      [ctx.orgId],
    );
    return result.rows;
  }, open);
  return rows.map((row) => ({
    product_id: Number(row.product_id),
    name: String(row.name),
    description: String(row.description),
  }));
}

export async function writeProductEmbeddings(
  ctx: RequestTenant,
  rows: { product_id: number; embedding: number[] }[],
  open?: Connector,
): Promise<void> {
  await forTenant(ctx.connectionString, ctx.orgId, async (db) => {
    for (const row of rows) {
      await db.query(
        `update sales.products set description_embedding = $3::vector
         where org_id = $1 and product_id = $2`,
        [ctx.orgId, row.product_id, vectorLiteral(row.embedding)],
      );
    }
  }, open);
}

export function policySearchText(result: PolicySearch): string {
  if (result.abstained) return `abstained: true. ${result.message}`;
  const lines = result.passages.map(
    (passage) => `${passage.document} line ${passage.line} (similarity ${passage.similarity}): ${passage.content}`,
  );
  return [
    `${result.passages.length} passage(s) at or above similarity ${result.threshold}.`,
    ...lines,
    "Cite the document and line for any rule you use.",
  ].join("\n");
}

export function productSearchText(result: { abstained: boolean; threshold: number; products: ProductHit[]; message?: string }): string {
  if (result.abstained) return `abstained: true. ${result.message}`;
  const lines = result.products.map(
    (product) => `${product.name} (similarity ${product.similarity}): ${product.description}`,
  );
  return [`${result.products.length} product(s) at or above similarity ${result.threshold}.`, ...lines, "Cite the product name."].join("\n");
}
