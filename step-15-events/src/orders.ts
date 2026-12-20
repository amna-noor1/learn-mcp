import { forTenant, type Connector } from "./db";
import type { RequestTenant } from "./tenant";
import type { SavedOrder } from "./user-state";
import { companyStateStub } from "./user-state";
import {
  checkAndWriteThresholdEvent,
  writeOrderCreatedEvent,
  type EventOccurrence,
  type EventPublishEnv,
} from "./events";

export type OrderItemInput = {
  product_name: string;
  quantity: number;
};

type PlaceInput = {
  customer_name: string;
  order_date?: string;
  items: OrderItemInput[];
  order_id?: number;
};

export type PlaceResult = { ok: true; created: boolean; order: SavedOrder } | { ok: false; error: string };

function isRealDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function money(value: unknown): string {
  return Number(value).toFixed(2);
}

function sameOrder(order: SavedOrder, input: PlaceInput): boolean {
  if (order.customer_name.toLowerCase() !== input.customer_name.toLowerCase()) return false;
  if (order.lines.length !== input.items.length) return false;
  const wanted = new Map(input.items.map((item) => [item.product_name.toLowerCase(), item.quantity]));
  for (const line of order.lines) {
    if (wanted.get(line.product_name.toLowerCase()) !== line.quantity) return false;
  }
  return true;
}

export async function nextOrderId(who: RequestTenant, open?: Connector): Promise<number> {
  const row = await forTenant(who.connectionString, who.orgId, async (db) => {
    const result = await db.query(
      `select coalesce(max(order_id), 1000) + 1 as next_id from sales.orders where org_id = $1`,
      [who.orgId],
    );
    return result.rows[0];
  }, open);
  return Number(row?.next_id);
}

async function loadOrder(who: RequestTenant, orderId: number, open?: Connector): Promise<SavedOrder | null> {
  return forTenant(who.connectionString, who.orgId, async (db) => {
    const result = await db.query(
      `select o.order_id, o.order_date::text as order_date, c.name as customer_name,
              p.name as product_name, i.quantity, i.unit_price
       from sales.orders o
       join sales.customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
       join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
       join sales.products p on p.org_id = i.org_id and p.product_id = i.product_id
       where o.org_id = $1 and o.order_id = $2
       order by p.name, i.product_id`,
      [who.orgId, orderId],
    );
    if (result.rows.length === 0) return null;
    const lines = result.rows.map((line) => ({
      product_name: String(line.product_name),
      quantity: Number(line.quantity),
      unit_price: money(line.unit_price),
    }));
    const total = result.rows.reduce((sum, line) => sum + Number(line.quantity) * Number(line.unit_price), 0).toFixed(2);
    return {
      order_id: Number(result.rows[0].order_id),
      order_date: String(result.rows[0].order_date),
      customer_name: String(result.rows[0].customer_name),
      lines,
      total,
    };
  }, open);
}

// The company id is the signed-in company. order_id, when set, is the id reserved
// on that user's draft so a retry inserts the same row or finds the one already saved.
export async function placeOrder(
  who: RequestTenant,
  input: PlaceInput,
  open?: Connector,
  eventEnv?: EventPublishEnv,
): Promise<PlaceResult> {
  if (input.order_date && !isRealDate(input.order_date)) return { ok: false, error: "order_date is not a real date. Use YYYY-MM-DD." };
  if (input.items.length === 0) return { ok: false, error: "Add at least one product." };
  if (input.items.some((item) => !Number.isInteger(item.quantity) || item.quantity < 1)) {
    return { ok: false, error: "Quantity must be at least 1." };
  }
  const foldedNames = input.items.map((item) => item.product_name.toLowerCase());
  if (new Set(foldedNames).size !== foldedNames.length) return { ok: false, error: "Each product can appear only once on the order." };
  const customerNotFound = "Customer was not found.";
  const productNotFound = "Product was not found.";
  if (input.order_id) {
    const existing = await loadOrder(who, input.order_id, open);
    if (existing) {
      if (!sameOrder(existing, input)) return { ok: false, error: "Could not create the order. Please try again." };
      return { ok: true, created: false, order: existing };
    }
  }
  try {
    const events: EventOccurrence[] = [];
    const created = await forTenant(who.connectionString, who.orgId, async (db) => {
      const customer = await db.query(
        `select customer_id, name from sales.customers where org_id = $1 and lower(name) = lower($2)`,
        [who.orgId, input.customer_name],
      );
      if (customer.rows.length === 0) return { error: customerNotFound };
      if (customer.rows.length > 1) return { error: "More than one customer has that name." };
      const products = await db.query(
        `select product_id, name, unit_price from sales.products where org_id = $1 and lower(name) = any($2::text[])`,
        [who.orgId, foldedNames],
      );
      const byName = new Map<string, { product_id: number; name: string }[]>();
      for (const row of products.rows) {
        const key = String(row.name).toLowerCase();
        const matches = byName.get(key) ?? [];
        matches.push({ product_id: Number(row.product_id), name: String(row.name) });
        byName.set(key, matches);
      }
      const resolved: { product_id: number; name: string; quantity: number }[] = [];
      for (const item of input.items) {
        const matches = byName.get(item.product_name.toLowerCase()) ?? [];
        if (matches.length === 0) return { error: productNotFound };
        if (matches.length > 1) return { error: "More than one product has that name." };
        resolved.push({ product_id: matches[0].product_id, name: matches[0].name, quantity: item.quantity });
      }
      let orderId = input.order_id;
      if (!orderId) {
        const next = await db.query(
          `select coalesce(max(order_id), 1000) + 1 as next_id from sales.orders where org_id = $1`,
          [who.orgId],
        );
        orderId = Number(next.rows[0].next_id);
      }
      const customerId = Number(customer.rows[0].customer_id);
      const inserted = await db.query(
        `insert into sales.orders (org_id, order_id, customer_id, order_date)
         select c.org_id, $2, c.customer_id, coalesce($3::date, current_date)
         from sales.customers c
         where c.org_id = $1 and c.customer_id = $4
         on conflict (org_id, order_id) do nothing
         returning order_id, order_date::text as order_date`,
        [who.orgId, orderId, input.order_date ?? null, customerId],
      );
      if (inserted.rows.length !== 1) return { raced: true, orderId };
      const lines = await db.query(
        `insert into sales.order_items (org_id, order_id, product_id, quantity, unit_price)
         select $1, $2, p.product_id, u.quantity, p.unit_price
         from unnest($3::int[], $4::int[]) as u(product_id, quantity)
         join sales.products p on p.org_id = $1 and p.product_id = u.product_id
         returning sales.order_items.product_id, sales.order_items.quantity, sales.order_items.unit_price`,
        [who.orgId, orderId, resolved.map((line) => line.product_id), resolved.map((line) => line.quantity)],
      );
      if (lines.rows.length !== input.items.length) throw new Error("product price copy did not cover every line");
      const nameById = new Map(resolved.map((line) => [line.product_id, line.name]));
      const priced = lines.rows.map((line) => ({
        product_name: nameById.get(Number(line.product_id)) ?? "",
        quantity: Number(line.quantity),
        unit_price: money(line.unit_price),
      }));
      const total = lines.rows.reduce((sum, line) => sum + Number(line.quantity) * Number(line.unit_price), 0).toFixed(2);
      const envelope = {
        orgId: who.orgId,
        userId: who.userId,
        requestId: who.requestId,
      };
      events.push(await writeOrderCreatedEvent(
        db,
        who.orgId,
        envelope,
        orderId,
        total,
        String(customer.rows[0].name),
      ));
      const thresholdResult = await db.query(
        `select threshold from sales.threshold_config where org_id = $1`,
        [who.orgId],
      );
      if (thresholdResult.rows.length === 1) {
        const month = String(inserted.rows[0].order_date).slice(0, 7);
        const monthly = await db.query(
          `select coalesce(sum(i.quantity * i.unit_price), 0) as total
           from sales.orders o
           join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
           where o.org_id = $1 and date_trunc('month', o.order_date) = date_trunc('month', $2::date)`,
          [who.orgId, inserted.rows[0].order_date],
        );
        const thresholdEvent = await checkAndWriteThresholdEvent(
          db,
          who.orgId,
          envelope,
          month,
          String(monthly.rows[0].total),
          String(thresholdResult.rows[0].threshold),
        );
        if (thresholdEvent) events.push(thresholdEvent);
      }
      return {
        order: {
          order_id: orderId,
          order_date: String(inserted.rows[0].order_date),
          customer_name: String(customer.rows[0].name),
          lines: priced,
          total,
        } satisfies SavedOrder,
      };
    }, open);
    if ("error" in created) return { ok: false, error: created.error ?? "Could not create the order." };
    if ("raced" in created) {
      const existing = await loadOrder(who, Number(created.orderId), open);
      if (existing && sameOrder(existing, input)) return { ok: true, created: false, order: existing };
      return { ok: false, error: "Could not create the order. Please try again." };
    }
    for (const event of events) {
      try {
        await eventEnv?.EVENTS_QUEUE?.send({ kind: "event", event, attempt: 1 });
        if (
          event.name === "sales.threshold_reached" &&
          "month" in event.data &&
          eventEnv?.USER_STATE
        ) {
          await companyStateStub({ USER_STATE: eventEnv.USER_STATE }, who.orgId, who.userId)
            .markThresholdSent(event.data.month, event.data.threshold);
        }
      } catch (error) {
        console.error("event queue publish failed", error instanceof Error ? error.message : error);
      }
    }
    return { ok: true, created: true, order: created.order };
  } catch {
    console.error("create_order failed");
    return { ok: false, error: "Could not create the order. Please try again." };
  }
}
