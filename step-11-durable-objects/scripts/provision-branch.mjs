import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { applyMigrations } from "../db/apply-migrations.mjs";
import { connectorUrl, setConnectorPassword } from "../db/setup-connector.mjs";
import { redact, requiredSecret } from "../db/secrets.mjs";
import { loadLocalEnv } from "./load-local-env.mjs";
import { createHyperdrive } from "./hyperdrive-api.mjs";

// Creates the step-11 Neon branches from step-10, applies migrations there, and
// creates this step's D1, KV and Hyperdrive configs. Connection strings and tokens
// are written to the git-ignored local env file and are never printed.
// Step 09's branches and Cloudflare resources are not modified.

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
  "3f9b61caa87247c0a31f32f3172aa88a",
  "7419f54a6a634f0b8bb03ac326b25c96",
  "621b81b552f148caae86b1e45f86f1db",
  "0f903efb1d2843e1ac4559558d0538ec",
]);
const PREVIOUS_IDS = {
  hyperdrive: "621b81b552f148caae86b1e45f86f1db",
  enterprise: "0f903efb1d2843e1ac4559558d0538ec",
  d1: "da804248-f886-4529-9328-f23ccad14009",
  kv: "30f999db5dd742b189701056aa1195da",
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

function ensureEnterprise(id) {
  if (FORBIDDEN_HYPERDRIVE.has(id)) throw new Error("Hyperdrive id collides with an earlier step");
  const wranglerPath = "wrangler.jsonc";
  const configPath = "cloudflare.config.ts";
  let wrangler = fs.readFileSync(wranglerPath, "utf8");
  let config = fs.readFileSync(configPath, "utf8");
  if (wrangler.includes(PREVIOUS_IDS.enterprise)) {
    replaceId(PREVIOUS_IDS.enterprise, id);
    return;
  }
  if (wrangler.includes(id) && config.includes(id)) return;
  if (wrangler.includes("HYPERDRIVE_ENTERPRISE") || config.includes("HYPERDRIVE_ENTERPRISE")) {
    throw new Error("enterprise binding exists with an unknown id");
  }
  const marker = '"binding": "HYPERDRIVE"';
  const start = wrangler.indexOf(marker);
  const end = wrangler.indexOf("]", start);
  if (start < 0 || end < 0) throw new Error("wrangler.jsonc has no shared Hyperdrive binding");
  const before = wrangler.slice(0, end).replace(/\s*$/, "");
  if (!before.endsWith("}")) throw new Error("could not insert the enterprise Hyperdrive binding");
  wrangler = before + `,
    {
      "binding": "HYPERDRIVE_ENTERPRISE",
      "id": "${id}"
    }
  ` + wrangler.slice(end);
  const cfMarker = "HYPERDRIVE: bindings.hyperdrive({";
  const cfStart = config.indexOf(cfMarker);
  const cfEnd = config.indexOf("}),", cfStart);
  if (cfStart < 0 || cfEnd < 0) throw new Error("cloudflare.config.ts has no shared Hyperdrive binding");
  const insertAt = cfEnd + "}),".length;
  config = config.slice(0, insertAt) + `
			HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({
				id: "${id}",
			}),` + config.slice(insertAt);
  fs.writeFileSync(wranglerPath, wrangler);
  fs.writeFileSync(configPath, config);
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
  const created = await neon(["branches", "create", "--name", "step-11", "--parent", "step-10", "--project-id", projectId]);
  const blob = created.out + "\n" + created.err;
  const exists = /already exists/i.test(blob);
  if (created.code !== 0 && !exists) throw new Error(label + " branch: " + redact(blob).slice(0, 400));
  console.log(label, exists ? "branch already exists" : "branch created");
  const cs = await neon(["connection-string", "--project-id", projectId, "--branch", "step-11", "--pooled", "false"]);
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
  const createdId = (blob.match(/"id"\s*:\s*"([0-9a-f]{32})"/i) || [])[1];
  if (createdId && !FORBIDDEN_HYPERDRIVE.has(createdId)) return createdId;
  const exists = /already exists/i.test(blob);
  if (created.code !== 0 && !exists) throw new Error(name + " hyperdrive: " + blob.slice(0, 400));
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

const finish = process.argv.includes("--finish");
let sharedApp;
let dedicatedApp;
let authSecret;
if (finish) {
  loadLocalEnv();
  sharedApp = requiredSecret("APP_DATABASE_URL");
  dedicatedApp = requiredSecret("DEDICATED_APP_DATABASE_URL");
  authSecret = requiredSecret("BETTER_AUTH_SECRET");
  console.log("using the existing local env file");
} else {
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

  sharedApp = connectorUrl(sharedOwner, sharedPassword);
  dedicatedApp = connectorUrl(dedicatedOwner, dedicatedPassword);
  authSecret = crypto.randomBytes(32).toString("hex");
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
}

let hyperdriveBlocked = false;
for (const item of [
  ["learn-mcp-step-11", sharedApp, PREVIOUS_IDS.hyperdrive, "shared"],
  ["learn-mcp-step-11-enterprise", dedicatedApp, PREVIOUS_IDS.enterprise, "enterprise"],
]) {
  const [name, connectionString, previous, label] = item;
  try {
    const id = await hyperdriveId(name, connectionString);
    if (FORBIDDEN_HYPERDRIVE.has(id)) throw new Error("Hyperdrive id collides with an earlier step");
    if (label === "enterprise") ensureEnterprise(id);
    else replaceId(previous, id);
    console.log("hyperdrive " + label, id);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/limit for how many Hyperdrives/i.test(message)) throw error;
    hyperdriveBlocked = true;
    console.log("hyperdrive " + label + " was not created: the account limit is 10");
  }
}

const d1 = await wrangler(["d1", "create", "learn-mcp-step-11-auth"], "n\n");
const d1Text = d1.out + "\n" + d1.err;
const d1Id = (d1Text.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i) || [])[0];
if (!d1Id || d1Id === PREVIOUS_IDS.d1) throw new Error("D1 create failed: " + redact(d1Text).slice(0, 400));
replaceId(PREVIOUS_IDS.d1, d1Id);
console.log("d1", d1Id);

const kv = await wrangler(["kv", "namespace", "create", "learn-mcp-step-11-settings"], "n\n");
const kvText = kv.out + "\n" + kv.err;
const kvId = (kvText.match(/[0-9a-f]{32}/i) || [])[0];
if (!kvId || kvId === PREVIOUS_IDS.kv) throw new Error("KV create failed: " + redact(kvText).slice(0, 400));
replaceId(PREVIOUS_IDS.kv, kvId);
console.log("kv", kvId);

const applied = await wrangler(["d1", "migrations", "apply", "learn-mcp-step-11-auth", "--remote"]);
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
if (hyperdriveBlocked) console.log("provision finished without new Hyperdrive configs");
else console.log("provision finished");
