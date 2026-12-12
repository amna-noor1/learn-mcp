import { spawn } from "node:child_process";
import pg from "pg";
import { redact, requiredSecret } from "../db/secrets.mjs";
import { loadLocalEnv } from "./load-local-env.mjs";

// Fills every empty shared company from Shared Traders, and writes a playbook
// for every company. Dedicated sales rows are not copied or deleted.
// Connection strings are never printed.

const SOURCE_NAME = "Shared Traders";
const DEDICATED_NAME = "Dedicated Traders";
const DATABASE = "learn-mcp-step-12-auth";

loadLocalEnv();

function run(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npx", "wrangler", ...args], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, CI: "true" },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", () => reject(new Error("could not start wrangler")));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

function resultsOf(payload) {
  const parsed = JSON.parse(payload);
  const blocks = Array.isArray(parsed) ? parsed : parsed.result || [parsed];
  const rows = [];
  for (const block of blocks) {
    if (Array.isArray(block?.results)) rows.push(...block.results);
  }
  return rows;
}

async function d1(sql) {
  const response = await run(["d1", "execute", DATABASE, "--remote", "--json", "--command", sql]);
  if (response.code !== 0) throw new Error("auth query failed: " + redact(response.err).slice(0, 300));
  return resultsOf(response.out);
}

function playbookFor(name) {
  if (name === DEDICATED_NAME) {
    return {
      sales_target: "Monthly revenue goal is PKR 90000. The discount ceiling is 8 percent.",
      product_terms: "Quote Office Chair only after the buyer sends a photo of the old chair. Payment is due on delivery.",
      sign_off_steps: "The director signs after the chart. A member cannot approve a discount.",
    };
  }
  if (name === SOURCE_NAME) {
    return {
      sales_target: "Monthly revenue goal is PKR 200000. A returning customer may be offered up to 15 percent.",
      product_terms: "Lead with Notebook A5. City delivery takes 5 days. Payment terms are 14 days.",
      sign_off_steps: "The owner reads the sales chart, then the orders table, then signs the monthly review.",
    };
  }
  return {
    sales_target: `Monthly revenue goal is PKR 200000 for ${name}. A returning customer may be offered up to 15 percent.`,
    product_terms: `Lead with Notebook A5. City delivery takes 5 days. This playbook is stored for ${name}.`,
    sign_off_steps: `The owner reads the chart, then the orders table, then signs. This sign-off belongs to ${name}.`,
  };
}

async function countOrders(client, orgId) {
  await client.query("begin");
  await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
  const result = await client.query("select count(*)::int as n from sales.orders where org_id = $1", [orgId]);
  await client.query("commit");
  return Number(result.rows[0].n);
}

async function salesTotals(client, orgId) {
  await client.query("begin");
  await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
  const result = await client.query(
    `select count(distinct o.order_id)::int as orders,
            coalesce(sum(i.quantity), 0)::int as units,
            coalesce(sum(i.quantity * i.unit_price), 0)::float8 as revenue
     from sales.orders o
     join sales.order_items i on i.org_id = o.org_id and i.order_id = o.order_id
     where o.org_id = $1`,
    [orgId],
  );
  await client.query("commit");
  const row = result.rows[0];
  return { orders: Number(row.orders), units: Number(row.units), revenue: Math.round(Number(row.revenue)) };
}

async function copySales(client, sourceId, targetId) {
  const existing = await countOrders(client, targetId);
  if (existing > 0) return "kept " + existing;
  await client.query("begin");
  await client.query(
    `insert into sales.categories (org_id, name)
     select $1, name from sales.categories where org_id = $2`,
    [targetId, sourceId],
  );
  await client.query(
    `insert into sales.customers (org_id, name, email, city)
     select $1, name, email, city from sales.customers where org_id = $2`,
    [targetId, sourceId],
  );
  await client.query(
    `insert into sales.products (org_id, name, category_id, unit_price, description, description_embedding)
     select $1, p.name, c2.category_id, p.unit_price, p.description, p.description_embedding
     from sales.products p
     join sales.categories c1 on c1.org_id = p.org_id and c1.category_id = p.category_id
     join sales.categories c2 on c2.org_id = $1 and c2.name = c1.name
     where p.org_id = $2`,
    [targetId, sourceId],
  );
  await client.query(
    `insert into sales.orders (org_id, order_id, customer_id, order_date)
     select $1, o.order_id, c2.customer_id, o.order_date
     from sales.orders o
     join sales.customers c1 on c1.org_id = o.org_id and c1.customer_id = o.customer_id
     join sales.customers c2 on c2.org_id = $1 and c2.email = c1.email
     where o.org_id = $2`,
    [targetId, sourceId],
  );
  await client.query(
    `insert into sales.order_items (org_id, order_id, product_id, quantity, unit_price)
     select $1, i.order_id, p2.product_id, i.quantity, i.unit_price
     from sales.order_items i
     join sales.products p1 on p1.org_id = i.org_id and p1.product_id = i.product_id
     join sales.products p2 on p2.org_id = $1 and p2.name = p1.name
     where i.org_id = $2`,
    [targetId, sourceId],
  );
  await client.query(
    `insert into staging.flat_sales
       (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
     select $1, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity
     from staging.flat_sales where org_id = $2`,
    [targetId, sourceId],
  );
  await client.query(
    `insert into sales.policy_documents (org_id, document_id, title, body)
     select $1, document_id, title, body from sales.policy_documents where org_id = $2`,
    [targetId, sourceId],
  );
  await client.query(
    `insert into sales.policy_passages (org_id, document_id, line, content, embedding)
     select $1, document_id, line, content, embedding from sales.policy_passages where org_id = $2`,
    [targetId, sourceId],
  );
  await client.query("commit");
  const copied = await countOrders(client, targetId);
  if (copied === 0) throw new Error("sales copy inserted no orders for " + targetId.slice(0, 4));
  return "copied " + copied;
}

async function writePlaybook(client, orgId, book) {
  await client.query("begin");
  await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
  await client.query(
    `insert into sales.company_playbook (org_id, sales_target, product_terms, sign_off_steps)
     values ($1, $2, $3, $4)
     on conflict (org_id) do update
       set sales_target = excluded.sales_target,
           product_terms = excluded.product_terms,
           sign_off_steps = excluded.sign_off_steps,
           updated_at = now()`,
    [orgId, book.sales_target, book.product_terms, book.sign_off_steps],
  );
  await client.query("commit");
}

const companies = await d1(`select id, name from organization order by name`);
const shared = new pg.Client({ connectionString: requiredSecret("DATABASE_URL") });
const dedicated = new pg.Client({ connectionString: requiredSecret("DEDICATED_DATABASE_URL") });
shared.on("error", (error) => console.error("shared database:", redact(error.message)));
dedicated.on("error", (error) => console.error("dedicated database:", redact(error.message)));
await shared.connect();
await dedicated.connect();
try {
  const dedicatedIds = new Set(
    (await shared.query(`select org_id from public.tenants where tier = 'dedicated'`)).rows.map((row) => row.org_id),
  );
  const source = companies.find((row) => row.name === SOURCE_NAME);
  if (!source) throw new Error("Shared Traders was not in the auth database");
  const sourceOrders = await countOrders(shared, source.id);
  console.log("source orders", sourceOrders);
  const seeded = [];
  for (const company of companies) {
    const onDedicated = dedicatedIds.has(company.id) || company.name === DEDICATED_NAME;
    if (onDedicated) {
      console.log(company.name, "dedicated sales left alone");
      continue;
    }
    let sales = "source " + sourceOrders;
    let filled = company.id === source.id;
    if (company.id !== source.id) {
      const before = await countOrders(shared, company.id);
      sales = before > 0 ? "kept " + before : await copySales(shared, source.id, company.id);
      filled = before === 0 || before > 0;
    }
    await writePlaybook(shared, company.id, playbookFor(company.name));
    const totals = await salesTotals(shared, company.id);
    console.log(company.name, sales, "orders", totals.orders, "units", totals.units, "revenue", totals.revenue);
    if (filled) seeded.push({ name: company.name, ...totals });
  }
  const empty = seeded.filter((row) => row.orders === 0);
  if (empty.length > 0) {
    console.error("a shared company still has zero orders");
    throw new Error("seed totals mismatch");
  }
  const extra = seeded.filter((row) => row.orders > 19);
  if (extra.length > 0) {
    console.log("companies with more than 19 orders (step 11 order 1020 may explain this):");
    for (const row of extra) console.log(row.name, row.orders, "orders", row.units, "units", row.revenue, "PKR revenue");
  }
  const sharedRow = seeded.find((row) => row.name === SOURCE_NAME);
  if (!sharedRow || sharedRow.orders !== 19 || sharedRow.units !== 59 || sharedRow.revenue !== 158150) {
    console.error(SOURCE_NAME, "totals", sharedRow);
    throw new Error("seed totals mismatch");
  }
  const after = await countOrders(shared, source.id);
  if (after !== sourceOrders) throw new Error("source order count changed");
  console.log("seed finished", companies.length, "companies");
} catch (error) {
  console.error("FAILED:", redact(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
} finally {
  await shared.end().catch(() => {});
  await dedicated.end().catch(() => {});
}
