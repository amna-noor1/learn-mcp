import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Connector } from "./db";
import {
  addPolicyDocument,
  findProducts,
  policySearchText,
  productSearchText,
  searchSalesPolicy,
  type EmbedEnv,
} from "./policy";
import type { RequestTenant } from "./tenant";

const searchInput = z.object({
  question: z.string().min(1).max(500).describe("The question in the user's own words."),
}).strict();

const addInput = z.object({
  document_id: z.string().min(1).max(40).describe("Short id such as discounts, returns or credit. Letters, numbers and hyphens only."),
  title: z.string().min(1).max(120).describe("Title shown with the document."),
  body: z.string().min(1).max(20000).describe("Numbered rules, one per line, such as 1. The rule text. The maximum saved length is 8000 characters."),
}).strict();

type ToolResult = {
  content: [{ type: "text"; text: string }];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

const ok = (text: string, structured: Record<string, unknown>): ToolResult => ({
  content: [{ type: "text", text }],
  structuredContent: structured,
});
const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });

export function registerPolicyTools(
  server: McpServer,
  env: EmbedEnv,
  who: RequestTenant,
  open?: Connector,
): void {
  server.registerTool(
    "search_sales_policy",
    {
      description:
        "Use this for any question about this company's discount, return or credit rules. Search the policies by meaning and return up to three passages with the document, the line and the similarity. Cite the document and line you use. If the result says abstained, tell the user the policies do not cover the question and do not guess. Do not send a company id.",
      inputSchema: searchInput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ question }) => {
      try {
        const result = await searchSalesPolicy(who, env, question, open);
        return ok(policySearchText(result), result);
      } catch {
        console.error("search_sales_policy failed");
        return fail("Could not search the policies right now.");
      }
    },
  );

  server.registerTool(
    "find_products",
    {
      description:
        "Use this to find products in this company's catalog by meaning, such as something for writing notes. Returns the product name, the description and the similarity. Cite the product name. If the result says abstained, say the catalog does not show a close match. Do not send a company id.",
      inputSchema: searchInput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    },
    async ({ question }) => {
      try {
        const result = await findProducts(who, env, question, open);
        return ok(productSearchText(result), result);
      } catch {
        console.error("find_products failed");
        return fail("Could not search products right now.");
      }
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      description:
        "Replace one policy document for this company. Owner or admin only. Send document_id, title and body. The body is numbered rules, one per line, such as 1. The rule text. The previous version of that document is replaced in one transaction. A member is refused. A document over 8000 characters is refused. Do not send a company id.",
      inputSchema: addInput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false },
    },
    async (input) => {
      const saved = await addPolicyDocument(who, env, input, open);
      if (!saved.ok) return fail(saved.message);
      const text = `Saved ${saved.document} with ${saved.rules} rule(s), replacing the previous version for this company.`;
      return ok(text, saved);
    },
  );
}
