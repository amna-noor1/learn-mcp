import { forTenant, type Connector } from "./db";
import type { RequestTenant } from "./tenant";
import { tenantKey } from "./tenant";
import type { KvLike } from "./settings";

const NOTE_ID = /^[a-z0-9_-]{1,40}$/;

export async function readOrder(
  ctx: RequestTenant,
  orderId: number,
  open?: Connector,
): Promise<{ order_id: number; order_date: string; customer: string } | null> {
  if (!Number.isInteger(orderId) || orderId < 1) return null;
  const row = await forTenant(
    ctx.connectionString,
    ctx.orgId,
    async (db) => {
      const result = await db.query(
        `select o.order_id, o.order_date::text as order_date, c.name as customer
         from sales.orders o
         join sales.customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
         where o.org_id = $1 and o.order_id = $2`,
        [ctx.orgId, orderId],
      );
      return result.rows[0] ?? null;
    },
    open,
  );
  if (!row) return null;
  return {
    order_id: Number(row.order_id),
    order_date: String(row.order_date),
    customer: String(row.customer),
  };
}

export function orderIdFromResourceUri(uri: string): number | null {
  const match = /^stockroom:\/\/orders\/(\d+)$/.exec(uri);
  if (!match) return null;
  const orderId = Number(match[1]);
  return Number.isInteger(orderId) && orderId > 0 ? orderId : null;
}

export function noteIdFromResourceUri(uri: string): string | null {
  const match = /^stockroom:\/\/notes\/([a-z0-9_-]{1,40})$/.exec(uri);
  return match ? match[1] : null;
}

// Notes are small KV values. The key always starts with this company's id.
export async function readNote(ctx: RequestTenant, kv: KvLike, noteId: string): Promise<string | null> {
  if (!NOTE_ID.test(noteId)) return null;
  const value = await kv.get(tenantKey(ctx, "note", noteId));
  return value;
}

export async function writeNote(ctx: RequestTenant, kv: KvLike, noteId: string, text: string): Promise<void> {
  if (!NOTE_ID.test(noteId)) throw new Error("Invalid note");
  await kv.put(tenantKey(ctx, "note", noteId), text);
}

// The prompt tells the model how to behave. It does not include a company id,
// so the text cannot be reused to point a tool at another company.
export function companyBrief(): string {
  return [
    "Help the signed-in company with its own orders, notes, settings and sales policies.",
    "For a policy question, use search_sales_policy and cite the document and line. If it abstains, say the policies do not cover the question.",
    "The company was chosen when this person connected.",
    "Do not ask for a company id or a user id, and do not send one to a tool.",
    "If they ask for another company's order, note or settings, say you cannot see it.",
    "To work in another company, they disconnect and connect again, then pick that company.",
  ].join(" ");
}
