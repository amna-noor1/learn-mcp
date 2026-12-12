import pg from "pg";
import { spawn } from "node:child_process";
import { redact } from "../db/secrets.mjs";

// Prints schema, forced RLS, and demo-row counts for the two Step 07 Neon
// projects. Connection strings stay in memory and are never printed.
// Run from the step folder: node scripts/check-live-schema.mjs

const PROJECTS = {
  shared: "super-morning-30489466",
  dedicated: "snowy-shape-78059523",
};

const REQUIRED = [
  "public.tenants",
  "sales.categories",
  "sales.customers",
  "sales.products",
  "sales.orders",
  "sales.order_items",
  "sales.company_settings",
  "staging.flat_sales",
  "staging.sales_1nf",
  "staging.orders_2nf",
  "staging.products_2nf",
  "staging.order_items_2nf",
];

function neonUrl(projectId) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.env.ComSpec || "cmd.exe",
      ["/d", "/s", "/c", "npx", "--yes", "neonctl@9.15.5", "connection-string", "--project-id", projectId, "--branch", "step-09", "--pooled", "false"],
      { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => {
      out += chunk;
    });
    child.stderr.on("data", (chunk) => {
      err += chunk;
    });
    child.on("error", () => reject(new Error("could not start neonctl")));
    child.on("close", (code) => {
      const line = out
        .split(/\r?\n/)
        .map((item) => item.trim())
        .find((item) => item.startsWith("postgres"));
      if (code !== 0 || !line) {
        reject(new Error(redact(err).slice(0, 300) || "neon connection-string failed"));
        return;
      }
      resolve(line);
    });
  });
}

async function inspect(label, url) {
  const client = new pg.Client({ connectionString: url });
  client.on("error", () => console.error(label + ": connection error"));
  await client.connect();
  try {
    const who = await client.query(
      "select current_user as role, rolsuper, rolbypassrls from pg_roles where rolname = current_user",
    );
    const migrations = await client.query("select filename from public.schema_migrations order by filename");
    const rls = await client.query(
      `select n.nspname || '.' || c.relname as table_name,
              c.relrowsecurity as enabled,
              c.relforcerowsecurity as forced
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where c.relkind = 'r'
         and n.nspname in ('sales', 'staging', 'public')
         and c.relname <> 'schema_migrations'
       order by 1`,
    );
    const connector = await client.query(
      "select rolsuper, rolbypassrls, rolcanlogin from pg_roles where rolname = 'stockroom_app'",
    );
    await client.query("begin");
    await client.query("select set_config('app.tenant_id', 'demo', true)");
    const demo = await client.query(
      "select (select count(*)::int from sales.customers where org_id = 'demo') as customers, (select count(*)::int from sales.orders where org_id = 'demo') as orders",
    );
    await client.query("rollback");
    const tenants = await client.query("select count(*)::int as n from public.tenants");
    return {
      role: who.rows[0],
      migrations: migrations.rows.map((row) => row.filename),
      tables: rls.rows,
      connector: connector.rows[0] || null,
      demoCustomers: demo.rows[0].customers,
      demoOrders: demo.rows[0].orders,
      tenantsVisible: tenants.rows[0].n,
    };
  } finally {
    await client.end().catch(() => {});
  }
}

const sharedUrl = await neonUrl(PROJECTS.shared);
const dedicatedUrl = await neonUrl(PROJECTS.dedicated);
const sharedHost = new URL(sharedUrl).hostname;
const dedicatedHost = new URL(dedicatedUrl).hostname;
console.log("hosts_differ", sharedHost !== dedicatedHost);
console.log("pooler_host", sharedHost.includes("-pooler") || dedicatedHost.includes("-pooler"));

const shared = await inspect("shared", sharedUrl);
const dedicated = await inspect("dedicated", dedicatedUrl);

function report(label, info) {
  console.log(label, "migrations", info.migrations.join(","));
  console.log(label, "owner_bypass", Boolean(info.role && (info.role.rolsuper || info.role.rolbypassrls)));
  console.log(label, "connector", info.connector);
  console.log(label, "demo_customers", info.demoCustomers, "demo_orders", info.demoOrders);
  console.log(label, "tenants_visible", info.tenantsVisible);
  for (const table of info.tables) {
    console.log(label, "table", table.table_name, "enabled", table.enabled, "forced", table.forced);
  }
}

report("shared", shared);
report("dedicated", dedicated);

const sameMigrations = shared.migrations.join() === dedicated.migrations.join();
console.log("migrations_match", sameMigrations);
let missing = false;
for (const label of ["shared", "dedicated"]) {
  const info = label === "shared" ? shared : dedicated;
  for (const name of REQUIRED) {
    const row = info.tables.find((table) => table.table_name === name);
    if (!row || row.enabled !== true || row.forced !== true) {
      missing = true;
      console.error("MISSING_RLS", label, name);
    }
  }
  if (!info.connector || info.connector.rolsuper || info.connector.rolbypassrls || !info.connector.rolcanlogin) {
    missing = true;
    console.error("CONNECTOR_ROLE", label);
  }
  if (Number(info.demoCustomers) < 1 || Number(info.demoOrders) < 1) {
    missing = true;
    console.error("DEMO_DATA", label);
  }
}
if (!sameMigrations || missing || sharedHost === dedicatedHost) process.exitCode = 1;
else console.log("live schema checks passed");
