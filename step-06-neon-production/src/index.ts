import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { z } from "zod";
import pg from "pg";
import { createAuth } from "./auth";
import { signInPage, consentPage } from "./pages";

type Who = { userId: string; orgId: string; role: string };

const ok = (text: string, structured: Record<string, unknown>) => ({
  content: [{ type: "text" as const, text }],
  structuredContent: structured,
});
const fail = (text: string) => ({ content: [{ type: "text" as const, text }], isError: true });
const html = (body: string) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });

// Who is calling? The user id comes from the verified token. The company and role are looked up
// in the sign-in database on every request, never taken from anything the model sends.
async function resolveUser(env: any, userId: string): Promise<Who> {
  const find = () =>
    env.DB.prepare("SELECT organizationId, role FROM member WHERE userId = ? LIMIT 1").bind(userId).first();
  let m: any = await find();
  if (!m) {
    // First sign-in: create a personal company for this user.
    const auth = createAuth(env);
    await (auth.api as any).createOrganization({
      body: { name: "My company", slug: "co-" + userId.slice(0, 8).toLowerCase(), userId },
    });
    m = await find();
  }
  if (!m) throw new Error("Could not find or create the company for this user");
  return { userId, orgId: String(m.organizationId), role: String(m.role) };
}

function safeMessage(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  return message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]");
}

function isRealDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// One transaction per tool call, as stockroom_app, through Hyperdrive.
// The company comes from the verified token. true keeps the setting on this transaction only,
// so a pooled connection cannot carry it into the next request.
async function forTenant<T>(
  env: { HYPERDRIVE?: { connectionString?: string } },
  orgId: string,
  fn: (db: pg.Client) => Promise<T>,
): Promise<T> {
  if (!orgId) throw new Error("Missing company");
  if (!env.HYPERDRIVE?.connectionString) throw new Error("HYPERDRIVE binding is missing");
  const client = new pg.Client({ connectionString: env.HYPERDRIVE.connectionString });
  client.on("error", (e: Error) => console.error("Neon connection error:", safeMessage(e)));
  await client.connect();
  try {
    await client.query("begin");
    await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (e) {
    await client.query("rollback").catch(() => {});
    throw e;
  } finally {
    await client.end().catch(() => {});
  }
}

// The ten named questions. Each one is fixed SQL that we wrote and reviewed.
// $1 is always the company of the signed-in user. $2 (only where "limited" is true) is the row limit.
const QUESTIONS: Record<string, { about: string; limited?: boolean; sql: string }> = {
  monthly_revenue: {
    about: "Revenue for each month",
    sql: `select to_char(date_trunc('month', o.order_date), 'YYYY-MM') as month, sum(i.quantity * i.unit_price) as revenue
          from sales.orders o
          join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
          where o.org_id = $1 group by 1 order by 1`,
  },
  top_products: {
    about: "Best-selling products by revenue",
    limited: true,
    sql: `select p.name as product, sum(i.quantity) as units, sum(i.quantity * i.unit_price) as revenue
          from sales.order_items i
          join sales.products p on p.org_id = i.org_id and p.product_id = i.product_id
          where i.org_id = $1 group by p.name order by revenue desc limit $2`,
  },
  best_customers: {
    about: "Customers who spent the most",
    limited: true,
    sql: `select c.name as customer, c.city, count(distinct o.order_id) as orders, sum(i.quantity * i.unit_price) as revenue
          from sales.customers c
          join sales.orders o on o.org_id = c.org_id and o.customer_id = c.customer_id
          join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
          where c.org_id = $1 group by c.customer_id, c.name, c.city order by revenue desc limit $2`,
  },
  revenue_by_category: {
    about: "Revenue for each product category",
    sql: `select cat.name as category, sum(i.quantity * i.unit_price) as revenue
          from sales.order_items i
          join sales.products p on p.org_id = i.org_id and p.product_id = i.product_id
          join sales.categories cat on cat.org_id = p.org_id and cat.category_id = p.category_id
          where i.org_id = $1 group by cat.name order by revenue desc`,
  },
  revenue_by_city: {
    about: "Revenue for each customer city",
    sql: `select c.city, sum(i.quantity * i.unit_price) as revenue
          from sales.customers c
          join sales.orders o on o.org_id = c.org_id and o.customer_id = c.customer_id
          join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
          where c.org_id = $1 group by c.city order by revenue desc`,
  },
  orders_per_customer: {
    about: "How many orders each customer placed",
    sql: `select c.name as customer, count(o.order_id) as orders
          from sales.customers c
          left join sales.orders o on o.org_id = c.org_id and o.customer_id = c.customer_id
          where c.org_id = $1 group by c.customer_id, c.name order by orders desc, c.name`,
  },
  average_order_value: {
    about: "Average value of an order",
    sql: `select round(avg(t.total), 2) as average_order_value, count(*) as orders
          from (select o.order_id, sum(i.quantity * i.unit_price) as total
                from sales.orders o
                join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
                where o.org_id = $1 group by o.order_id) t`,
  },
  units_sold_by_product: {
    about: "Units sold for each product",
    sql: `select p.name as product, sum(i.quantity) as units
          from sales.order_items i
          join sales.products p on p.org_id = i.org_id and p.product_id = i.product_id
          where i.org_id = $1 group by p.name order by units desc, p.name`,
  },
  biggest_orders: {
    about: "The orders with the highest total",
    limited: true,
    sql: `select o.order_id, o.order_date, c.name as customer, sum(i.quantity * i.unit_price) as total
          from sales.orders o
          join sales.customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
          join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
          where o.org_id = $1 group by o.order_id, o.order_date, c.name order by total desc limit $2`,
  },
  products_never_sold: {
    about: "Products that no order contains",
    sql: `select p.name as product, p.unit_price
          from sales.products p
          where p.org_id = $1
            and not exists (select 1 from sales.order_items i where i.org_id = p.org_id and i.product_id = p.product_id)
          order by p.name`,
  },
};
const QUESTION_NAMES = Object.keys(QUESTIONS) as [string, ...string[]];

// The same question asked of the flat spreadsheet and of the normalized tables.
const COMPARISONS: Record<string, { about: string; flat: string; normalized: string }> = {
  customer_cities: {
    about: "Which city does each customer live in?",
    flat: `select customer_name as customer, string_agg(distinct customer_city, ', ' order by customer_city) as cities,
                  count(distinct customer_city) as city_count
           from staging.flat_sales where org_id = $1 group by customer_name order by customer_name`,
    normalized: `select name as customer, city as cities, 1 as city_count
                 from sales.customers where org_id = $1 order by name`,
  },
  revenue_by_category: {
    about: "How much revenue does each category make?",
    flat: `select category, sum(quantity * unit_price) as revenue
           from staging.flat_sales where org_id = $1 group by category order by revenue desc`,
    normalized: QUESTIONS.revenue_by_category.sql,
  },
};
const COMPARISON_NAMES = Object.keys(COMPARISONS) as [string, ...string[]];

function createServer(env: any, who: Who) {
  const server = new McpServer({ name: "learn-mcp-step-06", version: "1.0.0" });

  server.registerTool(
    "describe_schema",
    {
      description:
        "Describe the sales database design: every table in the sales schema with its columns and its keys and constraints. Use it when I ask how the data is organized or what I can ask about.",
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      try {
        const { columns, constraints } = await forTenant(env, who.orgId, async (db) => {
          const columns = await db.query(
            `select table_name, column_name, data_type, is_nullable
             from information_schema.columns where table_schema = 'sales'
             order by table_name, ordinal_position`,
          );
          const constraints = await db.query(
            `select (select relname from pg_class where oid = c.conrelid) as table_name,
                    case c.contype when 'p' then 'primary key' when 'f' then 'foreign key'
                                   when 'u' then 'unique' else 'check' end as kind,
                    pg_get_constraintdef(c.oid) as definition
             from pg_constraint c where c.connamespace = 'sales'::regnamespace
             order by 1, 2`,
          );
          return { columns: columns.rows, constraints: constraints.rows };
        });
        const tables = [...new Set(columns.map((c: any) => c.table_name))];
        // The model reads the text, so the columns and the rules must be in the text too.
        const lines = tables.map((t) => {
          const cols = columns
            .filter((c: any) => c.table_name === t)
            .map((c: any) => `${c.column_name} ${c.data_type}${c.is_nullable === "NO" ? " not null" : ""}`)
            .join(", ");
          const rules = constraints
            .filter((c: any) => c.table_name === t)
            .map((c: any) => `${c.kind}: ${c.definition}`)
            .join("; ");
          return `${t}\n  columns: ${cols}\n  rules: ${rules}`;
        });
        return ok(`The sales schema has ${tables.length} tables.\n\n${lines.join("\n\n")}`, { tables, columns, constraints });
      } catch (e: any) {
        console.error("describe_schema failed:", safeMessage(e));
        return fail("Could not read the schema right now.");
      }
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      description:
        "Answer one of ten named sales questions for my company, such as monthly_revenue, top_products or best_customers. Pick the closest question name. Use it when I ask about sales, customers or products. Amounts are in PKR.",
      inputSchema: {
        question: z.enum(QUESTION_NAMES).describe("Which named question to answer"),
        limit: z.number().int().min(1).max(20).optional().describe("How many rows, for the ranked questions. Default 5."),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ question, limit }) => {
      const q = QUESTIONS[question];
      if (!q) return fail(`Unknown question "${question}".`);
      try {
        const params: unknown[] = q.limited ? [who.orgId, limit ?? 5] : [who.orgId];
        const rows = await forTenant(env, who.orgId, async (db) => {
          const result = await db.query(q.sql, params);
          return result.rows;
        });
        return ok(`${q.about}: ${rows.length} row(s). ${JSON.stringify(rows)}`, { question, rows });
      } catch (e) {
        console.error("answer_business_question failed:", safeMessage(e));
        return fail("Could not answer that question right now.");
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      description:
        "Run the same question against the old flat spreadsheet and against the normalized tables, and show the differences. Use it when I ask why normalization matters or why the spreadsheet gave odd answers.",
      inputSchema: {
        question: z.enum(COMPARISON_NAMES).describe("customer_cities or revenue_by_category"),
      },
      annotations: { readOnlyHint: true },
    },
    async ({ question }) => {
      const c = COMPARISONS[question];
      if (!c) return fail(`Unknown comparison "${question}".`);
      try {
        const { flat, normalized } = await forTenant(env, who.orgId, async (db) => {
          const flatRows = await db.query(c.flat, [who.orgId]);
          const normalizedRows = await db.query(c.normalized, [who.orgId]);
          return { flat: flatRows.rows, normalized: normalizedRows.rows };
        });
        return ok(
          `${c.about} Flat spreadsheet: ${JSON.stringify(flat)}. Normalized tables: ${JSON.stringify(normalized)}.`,
          { question, flat, normalized },
        );
      } catch (e) {
        console.error("compare_designs failed:", safeMessage(e));
        return fail("Could not run that comparison right now.");
      }
    },
  );

  // Orders have no status column, so there is no status filter.
  server.registerTool(
    "list_orders",
    {
      description:
        "List my company's orders, newest first, one page at a time. Filter by customer_id, product_id, or an order_date range (from, to). Orders have no status. Pass next_cursor back unchanged for the next page. Amounts are in PKR.",
      inputSchema: z.object({
        customer_id: z.number().int().positive().optional().describe("Only this customer's orders."),
        product_id: z.number().int().positive().optional().describe("Only orders that include this product."),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("First order date, YYYY-MM-DD."),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Last order date, YYYY-MM-DD."),
        limit: z.number().int().min(1).max(20).optional().describe("Page size. Default 10."),
        cursor: z.string().max(40).optional().describe("next_cursor from the previous page. Omit for the first page."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ customer_id, product_id, from, to, limit, cursor }) => {
      if ((from && !isRealDate(from)) || (to && !isRealDate(to))) return fail("Use real dates in YYYY-MM-DD.");
      let cursorDate: string | null = null;
      let cursorId: number | null = null;
      if (cursor) {
        const match = /^(\d{4}-\d{2}-\d{2}):(\d+)$/.exec(cursor);
        if (!match || !isRealDate(match[1])) return fail("That cursor is not valid. Ask for the first page again.");
        cursorDate = match[1];
        cursorId = Number(match[2]);
      }
      const pageSize = limit ?? 10;
      try {
        const rows = await forTenant(env, who.orgId, async (db) => {
          const result = await db.query(
            `select o.order_id, o.order_date::text as order_date, c.customer_id, c.name as customer,
                    coalesce(sum(i.quantity * i.unit_price), 0) as total
             from sales.orders o
             join sales.customers c on c.org_id = o.org_id and c.customer_id = o.customer_id
             left join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
             where o.org_id = $1
               and ($2::int is null or o.customer_id = $2)
               and ($3::date is null or o.order_date >= $3::date)
               and ($4::date is null or o.order_date <= $4::date)
               and ($5::int is null or exists (
                     select 1 from sales.order_items x
                     where x.org_id = $1 and x.order_id = o.order_id and x.product_id = $5
                   ))
               and (
                 $6::date is null
                 or o.order_date < $6::date
                 or (o.order_date = $6::date and o.order_id < $7::int)
               )
             group by o.order_id, o.order_date, c.customer_id, c.name
             order by o.order_date desc, o.order_id desc
             limit $8`,
            [who.orgId, customer_id ?? null, from ?? null, to ?? null, product_id ?? null, cursorDate, cursorId, pageSize + 1],
          );
          return result.rows;
        });
        const page = rows.slice(0, pageSize);
        const last = page[page.length - 1] as { order_date?: string; order_id?: number } | undefined;
        const next = rows.length > pageSize && last ? `${last.order_date}:${last.order_id}` : null;
        return ok(
          `${page.length} order(s). ${next ? "Pass next_cursor for the next page." : "End of the list."} ${JSON.stringify(page)}`,
          { orders: page, next_cursor: next },
        );
      } catch (e) {
        console.error("list_orders failed:", safeMessage(e));
        return fail("Could not list orders right now.");
      }
    },
  );

  server.registerTool(
    "get_sales_summary",
    {
      description:
        "Totals for my company, plus a short breakdown. by=product (the default) lists top products and includes product_id on every product row. by=month lists revenue each month, and by=customer lists who spent the most. Amounts are in PKR.",
      inputSchema: z.object({
        by: z.enum(["month", "product", "customer"]).optional().describe("Breakdown. Default product."),
        limit: z.number().int().min(1).max(20).optional().describe("Rows in a product or customer breakdown. Default 5."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ by, limit }) => {
      const choice = by ?? "product";
      // Product rows include product_id. create_order looks products up by name.
      // The shared top_products question stays grouped by name for answer_business_question.
      const productSql = `select p.product_id, p.name as product, sum(i.quantity) as units, sum(i.quantity * i.unit_price) as revenue
          from sales.order_items i
          join sales.products p on p.org_id = i.org_id and p.product_id = i.product_id
          where i.org_id = $1 group by p.product_id, p.name order by revenue desc limit $2`;
      const question = choice === "month" ? QUESTIONS.monthly_revenue : choice === "customer" ? QUESTIONS.best_customers : null;
      const sql = question ? question.sql : productSql;
      const params: unknown[] = !question || question.limited ? [who.orgId, limit ?? 5] : [who.orgId];
      try {
        const { totals, breakdown } = await forTenant(env, who.orgId, async (db) => {
          const totalsResult = await db.query(
            `select count(distinct o.order_id)::int as orders,
                    coalesce(sum(i.quantity), 0)::int as units,
                    coalesce(sum(i.quantity * i.unit_price), 0) as revenue
             from sales.orders o
             left join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
             where o.org_id = $1`,
            [who.orgId],
          );
          const breakdownResult = await db.query(sql, params);
          return { totals: totalsResult.rows[0], breakdown: breakdownResult.rows };
        });
        return ok(
          `Totals: ${JSON.stringify(totals)}. By ${choice}: ${JSON.stringify(breakdown)}`,
          { totals, by: choice, breakdown },
        );
      } catch (e) {
        console.error("get_sales_summary failed:", safeMessage(e));
        return fail("Could not summarize sales right now.");
      }
    },
  );

  server.registerTool(
    "list_products",
    {
      description:
        "Lists my company's products: product_id, name, unit_price, and category. create_order takes the product name, not the id. Amounts are in PKR.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(50).optional().describe("How many products to return. Default 50."),
      }),
      annotations: { readOnlyHint: true },
    },
    async ({ limit }) => {
      try {
        const products = await forTenant(env, who.orgId, async (db) => {
          const result = await db.query(
            `select p.product_id, p.name, p.unit_price, c.name as category
             from sales.products p
             join sales.categories c on c.org_id = p.org_id and c.category_id = p.category_id
             where p.org_id = $1
             order by p.name, p.product_id
             limit $2`,
            [who.orgId, limit ?? 50],
          );
          return result.rows;
        });
        return ok(
          `${products.length} product(s). create_order uses the product name. ${JSON.stringify(products)}`,
          { products },
        );
      } catch (e) {
        console.error("list_products failed:", safeMessage(e));
        return fail("Could not list products right now.");
      }
    },
  );

  // The person who creates the company is owner in Better Auth. Admin and member may write too.
  const writerRoles = new Set(["owner", "admin", "member"]);
  server.registerTool(
    "create_order",
    {
      description:
        "Create one order for my company. Use the customer's and products' names, no IDs needed. Send customer_name (exact name, any case) and items of product_name and quantity. order_date (YYYY-MM-DD) is optional and defaults to today. Do not send a price or a company id: the price is copied from the catalog, and the company is the signed-in one. Allowed for the company owner, an admin, or a member.",
      inputSchema: z.object({
        customer_name: z.string().min(1).max(200).describe("Exact customer name in my company. Case does not matter."),
        order_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "order_date must be YYYY-MM-DD").optional().describe("Order date, YYYY-MM-DD. Omit for today."),
        items: z.array(z.object({
          product_name: z.string().min(1).max(200).describe("Exact product name in my company. Case does not matter."),
          quantity: z.number().int().min(1).max(1000),
        })).min(1).max(20).describe("Lines to add. Each product name once."),
      }).strict(),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    },
    async ({ customer_name, order_date, items }) => {
      if (!writerRoles.has(who.role)) return fail("You cannot create orders for this company.");
      if (order_date && !isRealDate(order_date)) return fail("order_date is not a real date. Use YYYY-MM-DD.");
      if (items.some((item) => !Number.isInteger(item.quantity) || item.quantity < 1)) {
        return fail("Quantity must be at least 1.");
      }
      const foldedNames = items.map((item) => item.product_name.toLowerCase());
      if (new Set(foldedNames).size !== foldedNames.length) return fail("Each product can appear only once on the order.");
      // Same sentence when the row is missing and when it belongs to another company.
      const customerNotFound = "Customer was not found.";
      const productNotFound = "Product was not found.";
      try {
        const created = await forTenant(env, who.orgId, async (db) => {
          const customer = await db.query(
            `select customer_id, name from sales.customers where org_id = $1 and lower(name) = lower($2)`,
            [who.orgId, customer_name],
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
          for (const item of items) {
            const matches = byName.get(item.product_name.toLowerCase()) ?? [];
            if (matches.length === 0) return { error: productNotFound };
            if (matches.length > 1) return { error: "More than one product has that name." };
            resolved.push({ product_id: matches[0].product_id, name: matches[0].name, quantity: item.quantity });
          }
          const next = await db.query(
            `select coalesce(max(order_id), 1000) + 1 as next_id from sales.orders where org_id = $1`,
            [who.orgId],
          );
          const orderId = Number(next.rows[0].next_id);
          const customerId = Number(customer.rows[0].customer_id);
          // Lookups above wrote nothing. The company id is copied from the matching customer row.
          const inserted = await db.query(
            `insert into sales.orders (org_id, order_id, customer_id, order_date)
             select c.org_id, $2, c.customer_id, coalesce($3::date, current_date)
             from sales.customers c
             where c.org_id = $1 and c.customer_id = $4
             returning order_id, order_date::text as order_date`,
            [who.orgId, orderId, order_date ?? null, customerId],
          );
          if (inserted.rows.length !== 1) return { error: customerNotFound };
          // unit_price is the catalog price, not a value from the tool input.
          const lines = await db.query(
            `insert into sales.order_items (org_id, order_id, product_id, quantity, unit_price)
             select $1, $2, p.product_id, u.quantity, p.unit_price
             from unnest($3::int[], $4::int[]) as u(product_id, quantity)
             join sales.products p on p.org_id = $1 and p.product_id = u.product_id
             returning sales.order_items.product_id, sales.order_items.quantity, sales.order_items.unit_price`,
            [who.orgId, orderId, resolved.map((line) => line.product_id), resolved.map((line) => line.quantity)],
          );
          if (lines.rows.length !== items.length) throw new Error("product price copy did not cover every line");
          const nameById = new Map(resolved.map((line) => [line.product_id, line.name]));
          const priced = lines.rows.map((line) => ({
            product_name: nameById.get(Number(line.product_id)) ?? "",
            quantity: line.quantity,
            unit_price: line.unit_price,
          }));
          const total = lines.rows
            .reduce((sum, line) => sum + Number(line.quantity) * Number(line.unit_price), 0)
            .toFixed(2);
          return {
            order_id: orderId,
            order_date: String(inserted.rows[0].order_date),
            customer_name: String(customer.rows[0].name),
            lines: priced,
            total,
          };
        });
        if ("error" in created) return fail(created.error);
        return ok(
          `Created order ${created.order_id} on ${created.order_date} for ${created.customer_name} with ${created.lines.length} line(s). Total ${created.total} PKR.`,
          created,
        );
      } catch (e) {
        console.error("create_order failed:", safeMessage(e));
        return fail("Could not create the order. Please try again.");
      }
    },
  );

  return server;
}

export default {
  async fetch(request: Request, env: any): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === "/sign-in") return html(signInPage);
    if (path === "/consent") return html(consentPage);

    // Always show the sign-in page when an AI app starts a new connection (no saved login).
    // The continuation after sign-in carries a signed query (sig), so it passes through.
    if (
      path === "/api/auth/oauth2/authorize" &&
      request.method === "GET" &&
      !url.searchParams.has("sig")
    ) {
      const forced = new URL(request.url);
      forced.searchParams.set("prompt", "login");
      return createAuth(env).handler(new Request(forced, request));
    }

    // Better Auth owns everything under /api/auth.
    if (path.startsWith("/api/auth/")) return createAuth(env).handler(request);

    // Tells the AI app which login server protects /mcp (RFC 9728).
    if (path === "/.well-known/oauth-protected-resource" || path === "/.well-known/oauth-protected-resource/mcp") {
      return Response.json({
        resource: `${env.BETTER_AUTH_URL}/mcp`,
        authorization_servers: [`${env.BETTER_AUTH_URL}/api/auth`],
        bearer_methods_supported: ["header"],
        scopes_supported: ["openid", "profile", "email", "offline_access"],
      });
    }

    // Discovery documents: Better Auth serves them under /api/auth, so we forward them.
    if (path.startsWith("/.well-known/")) {
      const forwarded = new URL(request.url);
      forwarded.pathname = "/api/auth" + path.replace(/\/api\/auth$/, "");
      return createAuth(env).handler(new Request(forwarded, request));
    }

    if (path === "/mcp") {
      const auth = createAuth(env);
      const guarded = requireMcpAuth(
        auth,
        async (req: Request, claims: any) => {
          const who = await resolveUser(env, String(claims.sub));
          const handler = createMcpHandler(() => createServer(env, who), { legacy: "reject" });
          return handler.fetch(req);
        },
        { resource: `${env.BETTER_AUTH_URL}/mcp` },
      );
      return guarded(request);
    }

    return new Response("Stockroom sales server. The MCP endpoint is /mcp.", { status: 200 });
  },
};