import fs from "node:fs";
import pg from "pg";

// Usage: node db/matrix.mjs <orgId>
// The owner connection checks the catalog. stockroom_app proves what a tool can do.
// Every write test rolls back, so a failed check leaves the database unchanged.
const orgId = process.argv[2];
if (!orgId || orgId === "demo" || !/^[A-Za-z0-9_-]+$/.test(orgId)) {
  throw new Error("Use: node db/matrix.mjs <orgId> (not 'demo')");
}

const TABLES = [
  ["sales", "categories"],
  ["sales", "customers"],
  ["sales", "products"],
  ["sales", "orders"],
  ["sales", "order_items"],
  ["staging", "flat_sales"],
];

function readVar(name) {
  const line = fs.readFileSync(".dev.vars", "utf8").split(/\r?\n/).find((l) => l.startsWith(name + "="));
  if (!line) throw new Error(name + " line .dev.vars mein nahi mili");
  return line.slice(name.length + 1).trim();
}

function safe(e) {
  return String(e && e.message ? e.message : e).replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]");
}

const rows = [];
function check(name, ok, detail = "") {
  rows.push({ check: name, result: ok ? "PASS" : "FAIL", detail: ok ? "" : detail });
}

function finish() {
  console.table(rows);
  const failed = rows.filter((r) => r.result === "FAIL").length;
  if (failed === 0 && rows.length > 0) {
    console.log("ALL CHECKS PASSED");
  } else {
    console.log(`${failed} CHECK(S) FAILED`);
    process.exitCode = 1;
  }
}

async function rollback(client) {
  await client.query("rollback").catch(() => {});
}

let owner;
let app;
try {
  owner = new pg.Client({ connectionString: readVar("DATABASE_URL") });
  owner.on("error", (e) => console.error("Database connection error:", safe(e)));
  await owner.connect();

  const role = await owner.query(
    "select rolsuper, rolbypassrls from pg_roles where rolname = 'stockroom_app'",
  );
  if (!role.rows[0]) {
    check("role is not superuser and has no bypassrls", false, "role stockroom_app does not exist");
  } else {
    const ok = role.rows[0].rolsuper === false && role.rows[0].rolbypassrls === false;
    check("role is not superuser and has no bypassrls", ok, ok ? "" : "superuser or bypassrls is set");
  }

  for (const [schema, table] of TABLES) {
    const name = schema + "." + table;
    try {
      const rel = await owner.query(
        `select c.relrowsecurity as enabled, c.relforcerowsecurity as forced
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = $1 and c.relname = $2 and c.relkind = 'r'`,
        [schema, table],
      );
      const row = rel.rows[0];
      const ok = !!row && row.enabled === true && row.forced === true;
      check("RLS enabled and forced on " + name, ok, ok ? "" : "enabled or forced is off");
    } catch (e) {
      check("RLS enabled and forced on " + name, false, safe(e));
    }

    try {
      const priv = await owner.query(
        "select has_table_privilege('stockroom_app', $1, 'TRUNCATE') as allowed",
        [name],
      );
      const allowed = priv.rows[0] && priv.rows[0].allowed === true;
      check("no TRUNCATE on " + name, !allowed, allowed ? "TRUNCATE is granted" : "");
    } catch (e) {
      check("no TRUNCATE on " + name, false, safe(e));
    }
  }

  app = new pg.Client({ connectionString: readVar("APP_DATABASE_URL") });
  app.on("error", (e) => console.error("Database connection error:", safe(e)));
  await app.connect();

  // A new table would let the connector change the schema. Roll back if it ever succeeds.
  let createDenied = false;
  let createDetail = "";
  await app.query("begin");
  try {
    await app.query("create table sales._rls_matrix_probe (id integer)");
    createDetail = "CREATE succeeded";
  } catch (e) {
    createDenied = /permission denied/i.test(String(e.message));
    createDetail = createDenied ? "" : safe(e);
  } finally {
    await rollback(app);
  }
  const leftover = await owner.query("select to_regclass('sales._rls_matrix_probe') as name");
  if (leftover.rows[0] && leftover.rows[0].name) {
    await owner.query("drop table sales._rls_matrix_probe");
    createDenied = false;
    createDetail = "probe table was created";
  }
  check("cannot CREATE in schema sales", createDenied, createDetail);

  for (const [schema, table] of TABLES) {
    const name = schema + "." + table;
    try {
      await app.query("begin");
      const seen = await app.query(`select count(*)::int as n from ${schema}.${table}`);
      const n = Number(seen.rows[0].n);
      check(name + " with no tenant: 0 rows", n === 0, n === 0 ? "" : "saw " + n);
    } catch (e) {
      check(name + " with no tenant: 0 rows", false, safe(e));
    } finally {
      await rollback(app);
    }

    try {
      // Count as the owner with the company set, so FORCE RLS still lets us see the truth.
      await owner.query("begin");
      await owner.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      const mine = await owner.query(
        `select count(*)::int as n from ${schema}.${table} where org_id = $1`,
        [orgId],
      );
      await owner.query("select set_config('app.tenant_id', 'demo', true)");
      const demo = await owner.query(
        `select count(*)::int as n from ${schema}.${table} where org_id = 'demo'`,
      );
      const ownerMine = Number(mine.rows[0].n);
      const ownerDemo = Number(demo.rows[0].n);
      await rollback(owner);

      // is_local = true: the company lasts only for this transaction.
      await app.query("begin");
      await app.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      const split = await app.query(
        `select count(*) filter (where org_id = $1)::int as mine,
                count(*) filter (where org_id <> $1)::int as others
         from ${schema}.${table}`,
        [orgId],
      );
      const appMine = Number(split.rows[0].mine);
      const appOthers = Number(split.rows[0].others);
      const ok = ownerMine > 0 && ownerDemo > 0 && appMine === ownerMine && appOthers === 0;
      const detail = ok
        ? ""
        : "own " + appMine + " (expected " + ownerMine + "), other " + appOthers + ", demo rows " + ownerDemo;
      check(name + " with tenant: own rows only", ok, detail);
    } catch (e) {
      check(name + " with tenant: own rows only", false, safe(e));
    } finally {
      await rollback(app);
      await rollback(owner);
    }
  }

  // Insert an order for demo while this company is set. WITH CHECK must reject it.
  await owner.query("begin");
  let customerId = null;
  let orderId = null;
  try {
    await owner.query("select set_config('app.tenant_id', 'demo', true)");
    const found = await owner.query(
      `select customer_id,
              (select coalesce(max(order_id), 0) + 1 from sales.orders where org_id = 'demo') as next_id
       from sales.customers
       where org_id = 'demo'
       order by customer_id
       limit 1`,
    );
    if (found.rows[0]) {
      customerId = found.rows[0].customer_id;
      orderId = found.rows[0].next_id;
    }
  } finally {
    await rollback(owner);
  }

  if (customerId == null) {
    check("insert into another company is rejected by row-level security", false, "no demo customer to test with");
  } else {
    await app.query("begin");
    try {
      await app.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      await app.query(
        `insert into sales.orders (org_id, order_id, customer_id, order_date)
         values ('demo', $1, $2, current_date)`,
        [orderId, customerId],
      );
      check("insert into another company is rejected by row-level security", false, "insert succeeded");
    } catch (e) {
      const rejected = /row-level security/i.test(String(e.message));
      check("insert into another company is rejected by row-level security", rejected, rejected ? "" : safe(e));
    } finally {
      await rollback(app);
    }
  }
} catch (e) {
  check("finished the matrix", false, safe(e));
} finally {
  if (owner) await owner.end().catch(() => {});
  if (app) await app.end().catch(() => {});
}

finish();
