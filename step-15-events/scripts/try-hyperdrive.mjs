import fs from "node:fs";
import { requiredSecret } from "../db/secrets.mjs";
import { createHyperdrive } from "./hyperdrive-api.mjs";
import { loadLocalEnv } from "./load-local-env.mjs";

loadLocalEnv();
const previous = "b59cf52fde8a483386b92ac8ea463521";
try {
  const id = await createHyperdrive({
    name: "learn-mcp-step-15",
    connectionString: requiredSecret("APP_DATABASE_URL"),
  });
  if (id === previous) throw new Error("refusing to keep the shared step 11 config");
  for (const file of ["wrangler.jsonc", "cloudflare.config.ts"]) {
    const raw = fs.readFileSync(file, "utf8");
    if (!raw.includes(previous)) throw new Error(file + " is missing the shared config id");
    fs.writeFileSync(file, raw.replaceAll(previous, id));
  }
  console.log("created", id);
} catch (error) {
  const message = error instanceof Error ? error.message : "create failed";
  console.log("FAILED", message);
  process.exitCode = 1;
}
