import { forTenant, type Connector } from "./db";
import { isAdmin, tenantKey, type RequestTenant } from "./tenant";

export type KvLike = {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
};

export type CompanySettings = {
  currency: string;
  fiscal_year_start: number;
  sales_threshold: string;
  tier: "shared" | "dedicated";
};

// The column default is 0, which made a company look like it had no large-order bar.
// 10000 PKR is the demo bar until an owner or admin saves a different one.
const DEFAULT_SALES_THRESHOLD = 10000;

const INSERT_SETTINGS = `insert into sales.company_settings (org_id, currency, fiscal_year_start, sales_threshold)
select c.org_id, 'PKR', 1, $2
from (select $1::text as org_id) c
where c.org_id = $1
on conflict (org_id) do nothing`;

const SELECT_SETTINGS = `select currency, fiscal_year_start, sales_threshold
from sales.company_settings
where org_id = $1`;

const UPDATE_SETTINGS = `update sales.company_settings
set currency = $2, fiscal_year_start = $3, sales_threshold = $4, updated_at = now()
where org_id = $1
returning currency, fiscal_year_start, sales_threshold`;

function normalize(row: Record<string, unknown>, tier: CompanySettings["tier"]): CompanySettings | null {
  const currency = String(row.currency ?? "");
  const fiscal = Number(row.fiscal_year_start);
  const threshold = Number(row.sales_threshold);
  if (!/^[A-Z]{3}$/.test(currency) || !Number.isInteger(fiscal) || fiscal < 1 || fiscal > 12 || !Number.isFinite(threshold) || threshold < 0) {
    return null;
  }
  return {
    currency,
    fiscal_year_start: fiscal,
    sales_threshold: threshold.toFixed(2),
    tier,
  };
}

function readCached(raw: string | null, tier: CompanySettings["tier"]): CompanySettings | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const settings = normalize(parsed, tier);
    if (!settings || parsed.tier !== tier) return null;
    return settings;
  } catch {
    return null;
  }
}

export async function getCompanySettings(ctx: RequestTenant, kv: KvLike, open?: Connector): Promise<CompanySettings> {
  const key = tenantKey(ctx, "settings");
  const cached = readCached(await kv.get(key), ctx.tier);
  // A cached 0 is the old unset default. Read the database again so a fixed row shows up.
  if (cached && Number(cached.sales_threshold) !== 0) return cached;

  const row = await forTenant(
    ctx.connectionString,
    ctx.orgId,
    async (db) => {
      await db.query(INSERT_SETTINGS, [ctx.orgId, DEFAULT_SALES_THRESHOLD]);
      const result = await db.query(SELECT_SETTINGS, [ctx.orgId]);
      return result.rows[0] ?? null;
    },
    open,
  );
  if (!row) throw new Error("settings missing");
  const settings = normalize(row, ctx.tier);
  if (!settings) throw new Error("settings invalid");
  await kv.put(key, JSON.stringify(settings), { expirationTtl: 60 });
  return settings;
}

export async function updateCompanySettings(
  ctx: RequestTenant,
  kv: KvLike,
  input: { currency: string; fiscal_year_start: number; sales_threshold: number },
  open?: Connector,
): Promise<{ ok: true; settings: CompanySettings } | { ok: false; message: string }> {
  if (!isAdmin(ctx.role)) return { ok: false, message: "Only an owner or admin can change company settings." };
  if (!/^[A-Z]{3}$/.test(input.currency)) return { ok: false, message: "Currency must be three letters, such as PKR." };
  if (!Number.isInteger(input.fiscal_year_start) || input.fiscal_year_start < 1 || input.fiscal_year_start > 12) {
    return { ok: false, message: "Fiscal year start must be a month from 1 to 12." };
  }
  if (!Number.isFinite(input.sales_threshold) || input.sales_threshold < 0 || input.sales_threshold > 1_000_000_000) {
    return { ok: false, message: "Sales threshold must be zero or a positive amount." };
  }

  const row = await forTenant(
    ctx.connectionString,
    ctx.orgId,
    async (db) => {
      await db.query(INSERT_SETTINGS, [ctx.orgId, DEFAULT_SALES_THRESHOLD]);
      const result = await db.query(UPDATE_SETTINGS, [
        ctx.orgId,
        input.currency,
        input.fiscal_year_start,
        input.sales_threshold,
      ]);
      return result.rows[0] ?? null;
    },
    open,
  );
  if (!row) return { ok: false, message: "Could not save company settings." };
  const settings = normalize(row, ctx.tier);
  if (!settings) return { ok: false, message: "Could not save company settings." };
  await kv.delete(tenantKey(ctx, "settings"));
  return { ok: true, settings };
}

const SELECT_ORDER = `select o.order_id, o.order_date::text as order_date, c.name as customer
from sales.orders o
join sales.customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
where o.org_id = $1 and o.order_id = $2`;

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
      const result = await db.query(SELECT_ORDER, [ctx.orgId, orderId]);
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
  if (!Number.isInteger(orderId) || orderId < 1) return null;
  return orderId;
}

export function noteIdFromResourceUri(uri: string): string | null {
  const match = /^stockroom:\/\/notes\/([a-z0-9_-]{1,40})$/.exec(uri);
  return match ? match[1] : null;
}

export async function readNote(ctx: RequestTenant, kv: KvLike, noteId: string): Promise<string | null> {
  if (!/^[a-z0-9_-]{1,40}$/.test(noteId)) return null;
  const value = await kv.get(tenantKey(ctx, "note", noteId));
  return value;
}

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
