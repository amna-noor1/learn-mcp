import pg from "pg";
import { pathToFileURL } from "node:url";
import { loadLocalEnv } from "../scripts/load-local-env.mjs";
import { redact, requiredSecret } from "./secrets.mjs";

// Usage: node db/seed.mjs <your-organization-id> shared|dedicated
export function assertSeedTarget(orgId, which = "shared") {
  if (!orgId || orgId === "demo" || !/^[A-Za-z0-9_-]+$/.test(orgId)) {
    throw new Error("Use: node db/seed.mjs <your-organization-id> (not 'demo')");
  }
  if (which !== "shared" && which !== "dedicated") {
    throw new Error("Use: node db/seed.mjs <orgId> shared|dedicated");
  }
  return which === "dedicated" ? "DEDICATED_DATABASE_URL" : "DATABASE_URL";
}

async function seedCompany() {
  const orgId = process.argv[2];
  const envName = assertSeedTarget(orgId, process.argv[3] || "shared");
  const client = new pg.Client({ connectionString: requiredSecret(envName) });
  client.on("error", (e) => console.error("Database connection error:", redact(e.message)));
  await client.connect();

  try {
    // Never copy twice into the same company.
    const existing = await client.query("select count(*)::int as n from sales.customers where org_id = $1", [orgId]);
    if (existing.rows[0].n > 0) {
      console.log("This company already has data, nothing copied.");
    } else {
      await client.query("begin");

      await client.query(
        `insert into sales.categories (org_id, name)
         select $1, name from sales.categories where org_id = 'demo'`,
        [orgId],
      );
      await client.query(
        `insert into sales.customers (org_id, name, email, city)
         select $1, name, email, city from sales.customers where org_id = 'demo'`,
        [orgId],
      );
      await client.query(
        `insert into sales.products (org_id, name, category_id, unit_price, description)
         select $1, p.name, c2.category_id, p.unit_price, p.description
         from sales.products p
         join sales.categories c1 on c1.org_id = p.org_id and c1.category_id = p.category_id
         join sales.categories c2 on c2.org_id = $1 and c2.name = c1.name
         where p.org_id = 'demo'`,
        [orgId],
      );
      await client.query(
        `insert into sales.orders (org_id, order_id, customer_id, order_date)
         select $1, o.order_id, c2.customer_id, o.order_date
         from sales.orders o
         join sales.customers c1 on c1.org_id = o.org_id and c1.customer_id = o.customer_id
         join sales.customers c2 on c2.org_id = $1 and c2.email = c1.email
         where o.org_id = 'demo'`,
        [orgId],
      );
      await client.query(
        `insert into sales.order_items (org_id, order_id, product_id, quantity, unit_price)
         select $1, i.order_id, p2.product_id, i.quantity, i.unit_price
         from sales.order_items i
         join sales.products p1 on p1.org_id = i.org_id and p1.product_id = i.product_id
         join sales.products p2 on p2.org_id = $1 and p2.name = p1.name
         where i.org_id = 'demo'`,
        [orgId],
      );
      // The flat spreadsheet too, so compare_designs has something to compare.
      await client.query(
        `insert into staging.flat_sales
           (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
         select $1, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity
         from staging.flat_sales where org_id = 'demo'`,
        [orgId],
      );

      await client.query("commit");
      console.log("Copied the demo data into company", orgId);
    }
  } catch (e) {
    await client.query("rollback").catch(() => {});
    console.error("FAILED:", redact(e instanceof Error ? e.message : e));
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  if (!process.env.DATABASE_URL) loadLocalEnv();
  await seedCompany();
}
