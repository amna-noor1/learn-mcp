import { applyMigrations } from "./apply-migrations.mjs";
import { redact, requiredSecret } from "./secrets.mjs";

try {
  await applyMigrations(requiredSecret("DATABASE_URL"), "shared");
} catch (error) {
  console.error("FAILED:", redact(error instanceof Error ? error.message : error));
  process.exitCode = 1;
}
