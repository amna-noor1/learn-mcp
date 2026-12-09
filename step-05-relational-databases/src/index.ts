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

// One short-lived connection to Neon per tool call.
async function withDb<T>(env: any, run: (db: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: env.DATABASE_URL });
  // A dropped connection is logged instead of crashing the request.
  client.on("error", (e) => console.error("Neon connection error:", e.message));
  await client.connect();
  try {
    return await run(client);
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
  const server = new McpServer({ name: "learn-mcp-step-05", version: "1.0.0" });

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
        const { columns, constraints } = await withDb(env, async (db) => {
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
        console.error("describe_schema failed:", e.message);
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
        const rows = await withDb(env, async (db) => (await db.query(q.sql, params)).rows);
        return ok(`${q.about}: ${rows.length} row(s). ${JSON.stringify(rows)}`, { question, rows });
      } catch (e: any) {
        console.error("answer_business_question failed:", e.message);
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
        const { flat, normalized } = await withDb(env, async (db) => ({
          flat: (await db.query(c.flat, [who.orgId])).rows,
          normalized: (await db.query(c.normalized, [who.orgId])).rows,
        }));
        return ok(
          `${c.about} Flat spreadsheet: ${JSON.stringify(flat)}. Normalized tables: ${JSON.stringify(normalized)}.`,
          { question, flat, normalized },
        );
      } catch (e: any) {
        console.error("compare_designs failed:", e.message);
        return fail("Could not run that comparison right now.");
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