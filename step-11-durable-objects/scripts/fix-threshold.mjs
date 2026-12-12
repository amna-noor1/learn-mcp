import { spawn } from "node:child_process";
import pg from "pg";
import { redact, requiredSecret } from "../db/secrets.mjs";
import { loadLocalEnv } from "./load-local-env.mjs";

// The first settings insert used 0, so the large-order threshold read as 0.
// This sets that unset value to 10000 PKR and fills a playbook that has no number.
// Connection strings are never printed. Sales rows are not changed.

const DATABASE = "learn-mcp-step-11-auth";
const THRESHOLD = 10000;
const DEDICATED_NAME = "Dedicated Traders";
const SOURCE_NAME = "Shared Traders";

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

async function withTenant(client, orgId, fn) {
  await client.query("begin");
  try {
    await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    const value = await fn();
    await client.query("commit");
    return value;
  } catch (error) {
    await client.query("rollback");
    throw error;
  }
}

const listed = await run([
  "d1",
  "execute",
  DATABASE,
  "--remote",
  "--json",
  "--command",
  "select id, name from organization order by name",
]);
if (listed.code !== 0) throw new Error("auth query failed: " + redact(listed.err).slice(0, 200));
const companies = resultsOf(listed.out);

const shared = new pg.Client({ connectionString: requiredSecret("DATABASE_URL") });
const dedicated = new pg.Client({ connectionString: requiredSecret("DEDICATED_DATABASE_URL") });
shared.on("error", (error) => console.error("shared database:", redact(error.message)));
dedicated.on("error", (error) => console.error("dedicated database:", redact(error.message)));
await shared.connect();
await dedicated.connect();
try {
  const dedicatedIds = new Set(
    (await shared.query("select org_id from public.tenants where tier = 'dedicated'")).rows.map((row) => row.org_id),
  );
  let raised = 0;
  let filled = 0;
  for (const company of companies) {
    const client = dedicatedIds.has(company.id) || company.name === DEDICATED_NAME ? dedicated : shared;
    const book = playbookFor(company.name);
    const outcome = await withTenant(client, company.id, async () => {
      await client.query(
        `insert into sales.company_settings (org_id, currency, fiscal_year_start, sales_threshold)
         select $1::text, 'PKR', 1, $2
         where not exists (select 1 from sales.company_settings where org_id = $1)`,
        [company.id, THRESHOLD],
      );
      const updated = await client.query(
        `update sales.company_settings
         set sales_threshold = $2, updated_at = now()
         where org_id = $1 and sales_threshold = 0`,
        [company.id, THRESHOLD],
      );
      const current = await client.query(
        `select sales_target from sales.company_playbook where org_id = $1`,
        [company.id],
      );
      const target = current.rows[0]?.sales_target;
      let wrote = false;
      if (typeof target !== "string" || !/\d/.test(target)) {
        await client.query(
          `insert into sales.company_playbook (org_id, sales_target, product_terms, sign_off_steps)
           values ($1, $2, $3, $4)
           on conflict (org_id) do update
             set sales_target = excluded.sales_target,
                 product_terms = excluded.product_terms,
                 sign_off_steps = excluded.sign_off_steps,
                 updated_at = now()`,
          [company.id, book.sales_target, book.product_terms, book.sign_off_steps],
        );
        wrote = true;
      }
      const threshold = await client.query(
        `select sales_threshold::text as sales_threshold from sales.company_settings where org_id = $1`,
        [company.id],
      );
      return { raised: updated.rowCount > 0, wrote, threshold: threshold.rows[0]?.sales_threshold ?? "missing" };
    });
    if (outcome.raised) raised += 1;
    if (outcome.wrote) filled += 1;
    console.log(company.name, "threshold", outcome.threshold, outcome.wrote ? "playbook filled" : "playbook kept");
  }
  console.log("thresholds raised", raised, "playbooks filled", filled, "companies", companies.length);
} catch (error) {
  console.error("FAILED:", redact(error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
} finally {
  await shared.end().catch(() => {});
  await dedicated.end().catch(() => {});
}
