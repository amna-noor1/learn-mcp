import fs from "node:fs";
import { redact, requiredSecret } from "../db/secrets.mjs";
import { createHyperdrive } from "./hyperdrive-api.mjs";

// Creates the Hyperdrive config with query caching off. The connection string
// comes from the process environment and is sent in the API body. It is never
// placed on a command line and never printed.
// Run from the step folder: node scripts/create-hyperdrive.mjs shared|dedicated

const which = process.argv[2] || "shared";
const target =
  which === "dedicated"
    ? {
        env: "DEDICATED_APP_DATABASE_URL",
        name: "learn-mcp-step-09-enterprise",
        placeholder: "REPLACE_WITH_ENTERPRISE_HYPERDRIVE_ID",
      }
    : which === "shared"
      ? { env: "APP_DATABASE_URL", name: "learn-mcp-step-09", placeholder: "REPLACE_WITH_HYPERDRIVE_ID" }
      : null;
if (!target) {
  console.error("Use: node scripts/create-hyperdrive.mjs shared|dedicated");
  process.exit(1);
}

function saveId(id) {
  console.log("Hyperdrive id: " + id);
  for (const file of ["wrangler.jsonc", "cloudflare.config.ts"]) {
    const raw = fs.readFileSync(file, "utf8");
    if (!raw.includes(target.placeholder)) {
      console.log(file + " has no " + target.placeholder + " placeholder, so it was left unchanged.");
      continue;
    }
    fs.writeFileSync(file, raw.replace(target.placeholder, id));
    console.log("Saved that id in " + file + ".");
  }
}

try {
  const id = await createHyperdrive({
    name: target.name,
    connectionString: requiredSecret(target.env),
  });
  saveId(id);
} catch (error) {
  const message = redact(error instanceof Error ? error.message : error);
  if (/process environment|stockroom_app|pooler host/.test(message)) console.error("FAILED:", message);
  else console.error("FAILED: could not create the Hyperdrive config");
  if (message && !/process environment|stockroom_app|pooler host/.test(message)) {
    console.error(message.split(/\r?\n/).slice(-5).join("\n"));
  }
  process.exitCode = 1;
}
