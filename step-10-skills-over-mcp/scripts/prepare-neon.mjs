import crypto from "node:crypto";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { applyMigrations } from "../db/apply-migrations.mjs";
import { connectorUrl, setConnectorPassword } from "../db/setup-connector.mjs";
import { redact } from "../db/secrets.mjs";
import { createHyperdrive } from "./hyperdrive-api.mjs";
import { verifyLiveRls } from "./verify-live-rls.mjs";

console.error("Refusing to run. Step 10 migrates the step-10 Neon branch through scripts/provision-branch.mjs, so the step 09 databases stay as they are.");
process.exit(1);

const PROJECTS = {
  shared: "super-morning-30489466",
  dedicated: "snowy-shape-78059523",
};

function neonUrl(projectId) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.env.ComSpec || "cmd.exe",
      ["/d", "/s", "/c", "npx", "--yes", "neonctl@9.15.5", "connection-string", "--project-id", projectId],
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
        reject(new Error(redact(err).slice(0, 400) || "neon connection-string failed"));
        return;
      }
      resolve(line);
    });
  });
}

function saveId(placeholder, id) {
  for (const file of ["wrangler.jsonc", "cloudflare.config.ts"]) {
    const raw = fs.readFileSync(file, "utf8");
    if (raw.includes(id)) continue;
    if (!raw.includes(placeholder)) throw new Error(file + " is missing " + placeholder);
    fs.writeFileSync(file, raw.replace(placeholder, id));
  }
}

const sharedOwner = await neonUrl(PROJECTS.shared);
const dedicatedOwner = await neonUrl(PROJECTS.dedicated);
if (new URL(sharedOwner).hostname === new URL(dedicatedOwner).hostname) {
  throw new Error("shared and enterprise databases have the same host");
}
if (new URL(sharedOwner).hostname.includes("-pooler") || new URL(dedicatedOwner).hostname.includes("-pooler")) {
  throw new Error("owner URL uses the pooler host");
}
console.log("shared and enterprise hosts differ");

await applyMigrations(sharedOwner, "shared");
if (process.exitCode) process.exit(process.exitCode);
await applyMigrations(dedicatedOwner, "dedicated");
if (process.exitCode) process.exit(process.exitCode);

const sharedPassword = crypto.randomBytes(24).toString("hex");
const dedicatedPassword = crypto.randomBytes(24).toString("hex");
await setConnectorPassword(sharedOwner, sharedPassword);
await setConnectorPassword(dedicatedOwner, dedicatedPassword);
console.log("connector roles set");

const sharedApp = connectorUrl(sharedOwner, sharedPassword);
const dedicatedApp = connectorUrl(dedicatedOwner, dedicatedPassword);
try {
  await verifyLiveRls(sharedOwner, sharedApp, "shared");
  await verifyLiveRls(dedicatedOwner, dedicatedApp, "dedicated");
} catch (error) {
  console.error("RLS FAILED:", redact(error instanceof Error ? error.message : error));
  process.exit(1);
}

const sharedId = await createHyperdrive({ name: "learn-mcp-step-10", connectionString: sharedApp });
const dedicatedId = await createHyperdrive({ name: "learn-mcp-step-10-enterprise", connectionString: dedicatedApp });
if (sharedId === dedicatedId || sharedId === "c195ee17d1fd4d0ab13498eb7d88d30f" || dedicatedId === "c195ee17d1fd4d0ab13498eb7d88d30f") {
  throw new Error("Hyperdrive ids are not separate from step 06");
}
saveId("REPLACE_WITH_HYPERDRIVE_ID", sharedId);
saveId("REPLACE_WITH_ENTERPRISE_HYPERDRIVE_ID", dedicatedId);
console.log("hyperdrive shared", sharedId);
console.log("hyperdrive enterprise", dedicatedId);
