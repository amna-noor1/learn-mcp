import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { applyMigrations } from "../db/apply-migrations.mjs";
import { connectorUrl, setConnectorPassword } from "../db/setup-connector.mjs";
import { redact } from "../db/secrets.mjs";
import { createHyperdrive } from "./hyperdrive-api.mjs";

// Creates the step-09 Neon branches from step-08, applies migrations there, and
// creates this step's D1, KV and Hyperdrive configs. Connection strings and tokens
// are written to the git-ignored local env file and are never printed.
// Step 08's branches and Cloudflare resources are not modified.

const PROJECTS = {
  shared: "super-morning-30489466",
  dedicated: "snowy-shape-78059523",
};
const FORBIDDEN_HYPERDRIVE = new Set([
  "20d021bb0dee4bf68c95fcc58e80dbb8",
  "7ab748630b2b406eb13324dd3c948514",
  "c195ee17d1fd4d0ab13498eb7d88d30f",
  "4d3b7f9803ad4295936909281b08b5d6",
  "dd834551803b40069a4220c371eca5a4",
]);
const PREVIOUS_IDS = {
  hyperdrive: "4d3b7f9803ad4295936909281b08b5d6",
  enterprise: "dd834551803b40069a4220c371eca5a4",
  d1: "f0aca30b-dda3-4564-9044-4dfc3b2df650",
  kv: "e539f9b2c99a4bafb40322115bc8fd57",
};

function run(command, args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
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
    if (input) child.stdin.end(input);
    else child.stdin.end();
    child.on("error", () => reject(new Error("could not start " + command)));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

function neon(args) {
  const comspec = process.env.ComSpec || "cmd.exe";
  return run(comspec, ["/d", "/s", "/c", "npx", "--yes", "neonctl@9.15.5", ...args]);
}

function wrangler(args, input) {
  const comspec = process.env.ComSpec || "cmd.exe";
  return run(comspec, ["/d", "/s", "/c", "npx", "wrangler", ...args], input);
}

function readOauthToken() {
  const base = process.env.XDG_CONFIG_HOME || path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "xdg.config");
  const raw = fs.readFileSync(path.join(base, ".wrangler", "config", "default.toml"), "utf8");
  const match = raw.match(/^oauth_token\s*=\s*"([^"]+)"/m);
  if (!match) throw new Error("Wrangler is not logged in");
  return match[1];
}

function replaceId(previous, value) {
  if (previous === value) throw new Error("refusing to keep a previous step id");
  for (const file of ["wrangler.jsonc", "cloudflare.config.ts"]) {
    const raw = fs.readFileSync(file, "utf8");
    if (!raw.includes(previous) && raw.includes(value)) continue;
    if (!raw.includes(previous)) throw new Error(file + " is missing the previous id");
    fs.writeFileSync(file, raw.replaceAll(previous, value));
  }
}

function writeEnv(entries) {
  const lines = Object.entries(entries).map(([key, value]) => key + "=" + value);
  fs.writeFileSync(".dev.vars", lines.join("\n") + "\n");
}

async function branchUrl(projectId, label) {
  const created = await neon(["branches", "create", "--name", "step-09", "--parent", "step-08", "--project-id", projectId]);
  const blob = created.out + "\n" + created.err;
  const exists = /already exists/i.test(blob);
  if (created.code !== 0 && !exists) throw new Error(label + " branch: " + redact(blob).slice(0, 400));
  console.log(label, exists ? "branch already exists" : "branch created");
  const cs = await neon(["connection-string", "--project-id", projectId, "--branch", "step-09", "--pooled", "false"]);
  const line = cs.out
    .split(/\r?\n/)
    .map((item) => item.trim())
    .find((item) => item.startsWith("postgres"));
  if (cs.code !== 0 || !line) throw new Error(label + " connection-string failed: " + redact(cs.err).slice(0, 400));
  if (line.includes("-pooler")) throw new Error(label + " connection string uses the pooler host");
  return line;
}

async function hyperdriveId(name, connectionString) {
  try {
    return await createHyperdrive({ name, connectionString });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/Authentication error/i.test(message)) throw error;
    console.log(name, "API auth failed, creating with wrangler");
  }
  const created = await wrangler(
    ["hyperdrive", "create", name, "--connection-string", connectionString, "--caching-disabled"],
    "n\n",
  );
  const blob = redact(created.out + "\n" + created.err);
  const exists = /already exists/i.test(blob);
  if (created.code !== 0 && !exists) throw new Error(name + " hyperdrive: " + blob.slice(0, 400));
  const createdId = (blob.match(/"id"\s*:\s*"([0-9a-f]{32})"/i) || [])[1];
  if (createdId && !FORBIDDEN_HYPERDRIVE.has(createdId)) return createdId;
  const listed = await wrangler(["hyperdrive", "list", "--json"]);
  const listBlob = listed.out || "";
  let parsed = [];
  try {
    parsed = JSON.parse(listBlob);
  } catch {
    throw new Error(name + " hyperdrive id was not returned");
  }
  const rows = Array.isArray(parsed) ? parsed : [];
  const match = rows.find((row) => row && row.name === name);
  if (!match || !/^[0-9a-f]{32}$/.test(match.id) || FORBIDDEN_HYPERDRIVE.has(match.id)) {
    throw new Error(name + " hyperdrive id was not returned");
  }
  return match.id;
}

const sharedOwner = await branchUrl(PROJECTS.shared, "shared");
const dedicatedOwner = await branchUrl(PROJECTS.dedicated, "dedicated");
if (new URL(sharedOwner).hostname === new URL(dedicatedOwner).hostname) {
  throw new Error("shared and enterprise branches resolved to the same host");
}
console.log("branch hosts differ");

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
const authSecret = crypto.randomBytes(32).toString("hex");
writeEnv({
  DATABASE_URL: sharedOwner,
  APP_DATABASE_URL: sharedApp,
  DEDICATED_DATABASE_URL: dedicatedOwner,
  DEDICATED_APP_DATABASE_URL: dedicatedApp,
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE: sharedApp,
  CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE: dedicatedApp,
  BETTER_AUTH_SECRET: authSecret,
  WORKERS_AI_API_TOKEN: readOauthToken(),
});
console.log("local env file written");

const sharedId = await hyperdriveId("learn-mcp-step-09", sharedApp);
const dedicatedId = await hyperdriveId("learn-mcp-step-09-enterprise", dedicatedApp);
if (sharedId === dedicatedId || FORBIDDEN_HYPERDRIVE.has(sharedId) || FORBIDDEN_HYPERDRIVE.has(dedicatedId)) {
  throw new Error("Hyperdrive id collides with an earlier step");
}
replaceId(PREVIOUS_IDS.hyperdrive, sharedId);
replaceId(PREVIOUS_IDS.enterprise, dedicatedId);
console.log("hyperdrive shared", sharedId);
console.log("hyperdrive enterprise", dedicatedId);

const d1 = await wrangler(["d1", "create", "learn-mcp-step-09-auth"], "n\n");
const d1Text = d1.out + "\n" + d1.err;
const d1Id = (d1Text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i) || [])[0];
if (!d1Id || d1Id === PREVIOUS_IDS.d1) throw new Error("D1 create failed: " + redact(d1Text).slice(0, 400));
replaceId(PREVIOUS_IDS.d1, d1Id);
console.log("d1", d1Id);

const kv = await wrangler(["kv", "namespace", "create", "learn-mcp-step-09-settings"], "n\n");
const kvText = kv.out + "\n" + kv.err;
const kvId = (kvText.match(/[0-9a-f]{32}/i) || [])[0];
if (!kvId || kvId === PREVIOUS_IDS.kv) throw new Error("KV create failed: " + redact(kvText).slice(0, 400));
replaceId(PREVIOUS_IDS.kv, kvId);
console.log("kv", kvId);

const applied = await wrangler(["d1", "migrations", "apply", "learn-mcp-step-09-auth", "--remote"]);
if (applied.code !== 0) throw new Error("D1 migrations failed: " + redact(applied.err).slice(0, 400));
console.log("d1 migrations applied");

const listed = await wrangler(["secret", "list"]);
const names = listed.out + "\n" + listed.err;
if (/BETTER_AUTH_SECRET/.test(names)) {
  console.log("BETTER_AUTH_SECRET already set, left unchanged");
} else {
  const put = await wrangler(["secret", "put", "BETTER_AUTH_SECRET"], authSecret);
  if (put.code !== 0) throw new Error("secret put failed: " + redact(put.err).slice(0, 400));
  console.log("BETTER_AUTH_SECRET set");
}
console.log("provision finished");
