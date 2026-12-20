import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { z } from "zod";
import { closeCompany, inviteMember, listCompaniesForUser, removeMember, type D1Like } from "./membership";
import { tierForCompany } from "./request";
import {
  companyBrief,
  getCompanySettings,
  noteIdFromResourceUri,
  orderIdFromResourceUri,
  readNote,
  readOrder,
  updateCompanySettings,
  type KvLike,
} from "./settings";
import type { Connector } from "./db";
import type { RequestTenant } from "./tenant";
import type { HyperdriveEnv } from "./router";

const emptyInput = z.object({}).strict();
const settingsInput = z
  .object({
    currency: z.string().regex(/^[A-Z]{3}$/).describe("Three-letter currency code, such as PKR."),
    fiscal_year_start: z.number().int().min(1).max(12).describe("Month the fiscal year starts, 1 for January through 12 for December."),
    sales_threshold: z.number().min(0).max(1_000_000_000).describe("Sales amount that counts as a large order. Amounts are in the company currency."),
  })
  .strict();
const inviteInput = z
  .object({
    email: z.string().email().max(200).describe("Email address of the person to invite."),
    role: z.enum(["admin", "member"]).optional().describe("Role they receive. Default member. Owner cannot be invited."),
  })
  .strict();
const emailInput = z.object({ email: z.string().email().max(200).describe("Email address of the person in this company.") }).strict();
const closeInput = z
  .object({
    confirm_name: z.string().min(1).max(200).describe("The company name, exactly, to confirm closing it."),
  })
  .strict();

export const tenantToolInputs = {
  list_my_companies: emptyInput,
  get_company_settings: emptyInput,
  update_company_settings: settingsInput,
  invite_member: inviteInput,
  remove_member: emailInput,
  close_company: closeInput,
};

const privateCache = { cacheScope: "private" as const, ttlMs: 0 };
const notFound = (uri: string) => ({
  contents: [{ uri, mimeType: "application/json", text: JSON.stringify({ error: "Not found." }) }],
});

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
const denied = (text: string): ToolResult => ({
  content: [{ type: "text", text }],
  structuredContent: { error: "forbidden" },
  isError: true,
});

export function registerTenantTools(
  server: McpServer,
  env: HyperdriveEnv & { DB: D1Like; SETTINGS: KvLike },
  who: RequestTenant,
  open?: Connector,
): void {
  server.registerTool(
    "list_my_companies",
    {
      description:
        "List the companies I belong to, and which one this connection speaks for. To work in another company, I disconnect and connect again, then pick it. This tool does not switch company. It does not take a company id.",
      inputSchema: emptyInput,
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const rows = await listCompaniesForUser(env.DB, who.userId);
        const companies = [];
        for (const row of rows) {
          const tier = await tierForCompany(env, row.id, open);
          companies.push({
            name: row.name,
            role: row.role,
            tier,
            current: row.id === who.orgId,
          });
        }
        return ok(
          `${companies.length} company(ies). The current one is marked current. To work in another, disconnect and connect again. ${JSON.stringify(companies)}`,
          { companies },
        );
      } catch {
        console.error("list_my_companies failed");
        return fail("Could not list companies right now.");
      }
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      description:
        "Read this company's currency, fiscal year start and sales threshold. The company is the one chosen at connect time. tier says whether queries use the shared database or that company's own database.",
      inputSchema: emptyInput,
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const settings = await getCompanySettings(who, env.SETTINGS, open);
        return ok(
          `Currency ${settings.currency}, fiscal year starts in month ${settings.fiscal_year_start}, sales threshold ${settings.sales_threshold}. Database tier: ${settings.tier}.`,
          settings,
        );
      } catch {
        console.error("get_company_settings failed");
        return fail("Could not read company settings right now.");
      }
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      description:
        "Change this company's currency, fiscal year start and sales threshold. Owner or admin only. Send all three values. A member is refused. The company is the signed-in one. Do not send a company id.",
      inputSchema: settingsInput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async (input) => {
      try {
        const saved = await updateCompanySettings(who, env.SETTINGS, input, open);
        if (!saved.ok) return denied(saved.message);
        return ok(
          `Saved settings. Currency ${saved.settings.currency}, fiscal year starts in month ${saved.settings.fiscal_year_start}, sales threshold ${saved.settings.sales_threshold}.`,
          saved.settings,
        );
      } catch {
        console.error("update_company_settings failed");
        return fail("Could not save company settings right now.");
      }
    },
  );

  server.registerTool(
    "invite_member",
    {
      description:
        "Invite a person to this company by email, as member or admin. Owner or admin only. The server does not send email. Give them the accept path while they are signed in with that same verified email. Do not send a company id.",
      inputSchema: inviteInput,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    },
    async ({ email, role }) => {
      try {
        const invited = await inviteMember(env.DB, who, email, role ?? "member");
        if (!invited.ok) return denied(invited.message);
        return ok(
          `Invitation ready. The person signs in with ${email.trim().toLowerCase()} and opens /accept-invite?id=${invited.invitationId}. No email was sent.`,
          { accept_path: `/accept-invite?id=${invited.invitationId}` },
        );
      } catch {
        console.error("invite_member failed");
        return fail("Could not create the invitation right now.");
      }
    },
  );

  server.registerTool(
    "remove_member",
    {
      description:
        "Remove a person from this company by email. Owner or admin only. They lose access on their next call. You cannot remove yourself. Do not send a user id or a company id.",
      inputSchema: emailInput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ email }) => {
      try {
        const removed = await removeMember(env.DB, who, email);
        if (!removed.ok) return denied(removed.message);
        return ok("Removed from this company. Their next call is refused.", { removed: true });
      } catch {
        console.error("remove_member failed");
        return fail("Could not remove that person right now.");
      }
    },
  );

  server.registerTool(
    "close_company",
    {
      description:
        "Close this company so members can no longer use it. Owner only. confirm_name must be the company name exactly. This does not take a company id. Sales rows are kept and stay isolated.",
      inputSchema: closeInput,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    },
    async ({ confirm_name }) => {
      try {
        const closed = await closeCompany(env.DB, who, confirm_name);
        if (!closed.ok) return denied(closed.message);
        return ok("This company is closed. The next call is refused.", { closed: true });
      } catch {
        console.error("close_company failed");
        return fail("Could not close the company right now.");
      }
    },
  );

  server.registerResource(
    "company_settings",
    "stockroom://settings",
    {
      description: "Settings for the signed-in company. The URI does not contain a company id.",
      mimeType: "application/json",
      cacheHint: privateCache,
    },
    async (uri) => {
      try {
        const settings = await getCompanySettings(who, env.SETTINGS, open);
        return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(settings) }] };
      } catch {
        return notFound(uri.href);
      }
    },
  );

  server.registerResource(
    "order",
    new ResourceTemplate("stockroom://orders/{orderId}", { list: undefined }),
    {
      description: "One order in the signed-in company. orderId is an order number, not a company id. Another company's order is not found.",
      mimeType: "application/json",
      cacheHint: privateCache,
    },
    async (uri, variables) => {
      const raw = variables.orderId;
      const text = Array.isArray(raw) ? raw[0] : raw;
      const orderId = orderIdFromResourceUri(`stockroom://orders/${text ?? ""}`);
      if (orderId === null) return notFound(uri.href);
      const order = await readOrder(who, orderId, open);
      if (!order) return notFound(uri.href);
      return { contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(order) }] };
    },
  );

  server.registerResource(
    "note",
    new ResourceTemplate("stockroom://notes/{noteId}", { list: undefined }),
    {
      description: "One short note for the signed-in company. noteId is a note name, not a company id. Another company's note is not found.",
      mimeType: "text/plain",
      cacheHint: privateCache,
    },
    async (uri, variables) => {
      const raw = variables.noteId;
      const text = Array.isArray(raw) ? raw[0] : raw;
      const noteId = noteIdFromResourceUri(`stockroom://notes/${text ?? ""}`);
      if (!noteId) return notFound(uri.href);
      const note = await readNote(who, env.SETTINGS, noteId);
      if (note === null) return notFound(uri.href);
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: note }] };
    },
  );

  server.registerPrompt(
    "company_brief",
    {
      description: "How to help the signed-in company. Takes no arguments and no company id.",
      argsSchema: z.object({}).strict(),
    },
    async () => ({
      messages: [
        {
          role: "user" as const,
          content: { type: "text" as const, text: companyBrief() },
        },
      ],
    }),
  );
}
