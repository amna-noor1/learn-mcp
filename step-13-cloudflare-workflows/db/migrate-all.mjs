import { applyMigrations } from "./apply-migrations.mjs";
import { isUnsetDatabaseUrl, redact } from "./secrets.mjs";

// Applies db/migrations to every tenant database named in the process environment.
// Connection strings are never printed. A missing dedicated URL is skipped.

const targets = [
  { name: "shared", env: "DATABASE_URL", required: true },
  { name: "dedicated", env: "DEDICATED_DATABASE_URL", required: false },
];

try {
  for (const target of targets) {
    const value = (process.env[target.env] || "").trim();
    if (!target.required && isUnsetDatabaseUrl(value)) {
      console.log(target.name, "skip   ", "(set " + target.env + " when that database exists)");
      continue;
    }
    if (isUnsetDatabaseUrl(value)) throw new Error(target.env + " must be set in the process environment");
    await applyMigrations(value, target.name);
    if (process.exitCode) break;
  }
} catch (error) {
  console.error("FAILED:", redact(error instanceof Error ? error.message : error));
  process.exitCode = 1;
}
