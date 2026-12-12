import pg from "pg";
import { redact, requiredSecret } from "../db/secrets.mjs";

// Writes one registry row on the SHARED database (DATABASE_URL).
// Usage: node scripts/register-tenant.mjs <orgId> shared|dedicated
// The connection string is never printed.

const orgId = process.argv[2];
const tier = process.argv[3];
const binding = tier === "dedicated" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE";

if (!orgId || !/^[A-Za-z0-9_-]{1,80}$/.test(orgId) || (tier !== "shared" && tier !== "dedicated")) {
  console.error("Use: node scripts/register-tenant.mjs <orgId> shared|dedicated");
  process.exit(1);
}

const client = new pg.Client({ connectionString: requiredSecret("DATABASE_URL") });
client.on("error", () => console.error("database connection error"));
try {
  await client.connect();
  await client.query(
    `insert into public.tenants (org_id, tier, binding_name)
     values ($1, $2, $3)
     on conflict (org_id) do update set tier = excluded.tier, binding_name = excluded.binding_name`,
    [orgId, tier, binding],
  );
  console.log("Registered", tier, "company on the shared registry.");
} catch (error) {
  const message = redact(error && error.message ? error.message : error);
  console.error("FAILED:", message);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
