import { loadLocalEnv } from "./load-local-env.mjs";
import { applyMigrations } from "../db/apply-migrations.mjs";
import { isUnsetDatabaseUrl, redact } from "../db/secrets.mjs";

// Applies pending sales migrations. Connection strings stay in the environment
// and are never printed. Do not hard-code a database URL in this file.
loadLocalEnv();

try {
  const shared = (process.env.DATABASE_URL || "").trim();
  if (isUnsetDatabaseUrl(shared)) throw new Error("DATABASE_URL must be set");
  await applyMigrations(shared, "shared");
  const dedicated = (process.env.DEDICATED_DATABASE_URL || "").trim();
  if (!isUnsetDatabaseUrl(dedicated)) await applyMigrations(dedicated, "dedicated");
} catch (error) {
  console.error("FAILED:", redact(error instanceof Error ? error.message : error));
  process.exitCode = 1;
}
