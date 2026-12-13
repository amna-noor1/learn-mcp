import pg from "pg";
import { redact } from "../db/secrets.mjs";

const PROBE = "rlsprobe07";

// Proves the connector cannot see or write another company's row, then deletes
// the probe row. Connection strings are never printed.
export async function verifyLiveRls(ownerUrl, appUrl, label) {
  const owner = new pg.Client({ connectionString: ownerUrl });
  const app = new pg.Client({ connectionString: appUrl });
  owner.on("error", () => console.error(label + ": owner connection error"));
  app.on("error", () => console.error(label + ": connector connection error"));
  await owner.connect();
  await app.connect();
  try {
    if (new URL(ownerUrl).hostname !== new URL(appUrl).hostname) {
      throw new Error("connector host does not match the owner host");
    }
    const role = await owner.query("select rolsuper, rolbypassrls from pg_roles where rolname = 'stockroom_app'");
    if (!role.rows[0] || role.rows[0].rolsuper === true || role.rows[0].rolbypassrls === true) {
      throw new Error("stockroom_app can bypass row-level security");
    }

    await owner.query("begin");
    await owner.query("select set_config('app.tenant_id', $1, true)", [PROBE]);
    await owner.query(
      "insert into sales.customers (org_id, name, email, city) values ($1, 'Probe', $2, 'Probe')",
      [PROBE, PROBE + "@example.com"],
    );
    const created = await owner.query("select customer_id from sales.customers where org_id = $1", [PROBE]);
    await owner.query("commit");
    const customerId = created.rows[0].customer_id;

    await app.query("begin");
    await app.query("select set_config('app.tenant_id', 'demo', true)");
    const hidden = await app.query("select count(*)::int as n from sales.customers where org_id = $1", [PROBE]);
    const demo = await app.query("select count(*)::int as n from sales.customers where org_id = 'demo'");
    await app.query("rollback");
    if (Number(hidden.rows[0].n) !== 0) throw new Error("demo tenant can see the probe company");
    if (Number(demo.rows[0].n) < 1) throw new Error("demo tenant sees no customers");

    await app.query("begin");
    await app.query("select set_config('app.tenant_id', 'demo', true)");
    let rejected = false;
    try {
      await app.query(
        "insert into sales.orders (org_id, order_id, customer_id, order_date) values ($1, 99007, $2, current_date)",
        [PROBE, customerId],
      );
    } catch (error) {
      rejected = /row-level security/i.test(redact(error instanceof Error ? error.message : error));
    }
    await app.query("rollback");
    if (!rejected) throw new Error("cross-tenant insert was not rejected");

    await owner.query("begin");
    await owner.query("select set_config('app.tenant_id', $1, true)", [PROBE]);
    await owner.query("delete from sales.customers where org_id = $1", [PROBE]);
    await owner.query("commit");
    console.log(label, "RLS checks passed");
  } finally {
    await owner.query("begin").catch(() => {});
    await owner.query("select set_config('app.tenant_id', $1, true)", [PROBE]).catch(() => {});
    await owner.query("delete from sales.orders where org_id = $1", [PROBE]).catch(() => {});
    await owner.query("delete from sales.customers where org_id = $1", [PROBE]).catch(() => {});
    await owner.query("commit").catch(() => {});
    await owner.end().catch(() => {});
    await app.end().catch(() => {});
  }
}
