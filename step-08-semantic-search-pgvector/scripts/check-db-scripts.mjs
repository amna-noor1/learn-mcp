import fs from "node:fs";
import { setConnectorPassword } from "../db/setup-connector.mjs";
import { assertSeedTarget } from "../db/seed.mjs";
import { isUnsetDatabaseUrl, redact, requiredSecret } from "../db/secrets.mjs";
import { originFromUrl } from "./hyperdrive-api.mjs";

// Checks the database scripts without a database, a token, or a connection string.
// Run: node scripts/check-db-scripts.mjs

let failed = 0;
function check(condition, message) {
  if (!condition) {
    failed += 1;
    console.error("FAIL:", message);
  }
}

const hidden = "postgres://stockroom_app:s3cret-value@db.example/neondb";
const redacted = redact(hidden + ' {"password":"hunter2"}');
check(!redacted.includes("s3cret-value") && !redacted.includes("hunter2"), "redact removes the url and the password field");
check(redacted.includes("[redacted]"), "redact leaves a marker");

const saved = process.env.CHECK_DB_SCRIPTS_SECRET;
delete process.env.CHECK_DB_SCRIPTS_SECRET;
let missing = false;
try {
  requiredSecret("CHECK_DB_SCRIPTS_SECRET");
} catch (error) {
  missing = error instanceof Error && error.message.includes("process environment");
}
check(missing, "requiredSecret rejects an empty variable");
process.env.CHECK_DB_SCRIPTS_SECRET = "  kept  ";
check(requiredSecret("CHECK_DB_SCRIPTS_SECRET") === "kept", "requiredSecret trims the value");
if (saved === undefined) delete process.env.CHECK_DB_SCRIPTS_SECRET;
else process.env.CHECK_DB_SCRIPTS_SECRET = saved;

check(isUnsetDatabaseUrl(""), "an empty url is unset");
check(isUnsetDatabaseUrl("postgres://user:password@host/db"), "the example password@ host is unset");
check(isUnsetDatabaseUrl("REPLACE_WITH_URL"), "a REPLACE placeholder is unset");
check(isUnsetDatabaseUrl("postgres://user:pw@dedicated-host/db"), "dedicated-host is unset");
check(!isUnsetDatabaseUrl("postgres://user:real@ep-example.neon.tech/neondb"), "a non-placeholder url is set");

let wrongUser = false;
try {
  originFromUrl("postgres://neondb_owner:pw@ep-example.neon.tech/neondb");
} catch (error) {
  wrongUser = error instanceof Error && error.message.includes("stockroom_app");
}
check(wrongUser, "Hyperdrive origin rejects a non-connector user");

let pooler = false;
try {
  originFromUrl("postgres://stockroom_app:pw@ep-pooler.neon.tech/neondb");
} catch (error) {
  pooler = error instanceof Error && error.message.includes("-pooler");
}
check(pooler, "Hyperdrive origin rejects a pooler host");

const origin = originFromUrl("postgres://stockroom_app:pw@ep-example.neon.tech:5433/neondb");
check(origin.user === "stockroom_app", "origin user");
check(origin.host === "ep-example.neon.tech", "origin host");
check(origin.port === 5433, "origin port");
check(origin.database === "neondb", "origin database");
check(origin.password === "pw", "origin keeps the password only in the returned object");

let shortPassword = false;
try {
  await setConnectorPassword("postgres://unused.example/neondb", "short");
} catch (error) {
  shortPassword = error instanceof Error && error.message.includes("48 hex");
}
check(shortPassword, "connector password is rejected before any connection");

let demoRejected = false;
try {
  assertSeedTarget("demo", "shared");
} catch (error) {
  demoRejected = error instanceof Error && error.message.includes("not 'demo'");
}
check(demoRejected, "seed rejects the demo company id");
check(assertSeedTarget("org_123", "shared") === "DATABASE_URL", "shared seed uses DATABASE_URL");
check(assertSeedTarget("org_123", "dedicated") === "DEDICATED_DATABASE_URL", "dedicated seed uses DEDICATED_DATABASE_URL");

const files = [
  "db/migrate.mjs",
  "db/migrate-all.mjs",
  "db/seed.mjs",
  "db/setup-connector.mjs",
  "db/query.mjs",
  "db/matrix.mjs",
  "db/secrets.mjs",
  "db/apply-migrations.mjs",
  "scripts/create-hyperdrive.mjs",
  "scripts/register-tenant.mjs",
  "scripts/prepare-neon.mjs",
  "scripts/hyperdrive-api.mjs",
  "scripts/verify-live-rls.mjs",
];
for (const file of files) {
  const code = fs
    .readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
  check(!code.includes(".dev.vars"), file + " does not read .dev.vars");
}
check(!fs.readFileSync("scripts/create-hyperdrive.mjs", "utf8").includes("spawn("), "Hyperdrive creation does not spawn a process");
check(!fs.readFileSync("scripts/hyperdrive-api.mjs", "utf8").includes("spawn("), "Hyperdrive API client does not spawn a process");

if (failed) {
  console.error(failed + " db script check(s) failed");
  process.exitCode = 1;
} else {
  console.log("db script checks passed");
}
