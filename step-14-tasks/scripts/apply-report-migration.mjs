import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { applyMigrations } from "../db/apply-migrations.mjs";
import { redact } from "../db/secrets.mjs";
import { loadLocalEnv } from "./load-local-env.mjs";

// Applies committed migrations to the local branches and to the shared
// Hyperdrive this Worker reuses. Connection strings are never printed.

const HYPERDRIVE_ID = "b59cf52fde8a483386b92ac8ea463521";

function wrangler(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", "npx", "wrangler", ...args], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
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
    child.on("error", () => reject(new Error("could not start wrangler")));
    child.on("close", (code) => resolve({ code, out, err }));
  });
}

function findUrl(value) {
  if (typeof value === "string" && /^postgres(?:ql)?:\/\//i.test(value)) return value;
  if (!value || typeof value !== "object") return "";
  for (const child of Object.values(value)) {
    const found = findUrl(child);
    if (found) return found;
  }
  return "";
}

function writeDevVars() {
  const source = fs.readFileSync(new URL("../../step-12-queues/.dev.vars", import.meta.url), "utf8");
  const secret = crypto.randomBytes(32).toString("hex");
  const next = source.replace(/^BETTER_AUTH_SECRET=.*$/m, "BETTER_AUTH_SECRET=" + secret);
  if (next === source || !next.includes(secret)) throw new Error("could not set a new auth secret");
  fs.writeFileSync(new URL("../.dev.vars", import.meta.url), next);
  console.log("local env written with a new auth secret");
}

if (!fs.existsSync(new URL("../.dev.vars", import.meta.url))) writeDevVars();
else console.log("local env already present");

loadLocalEnv();
await applyMigrations(process.env.DATABASE_URL, "local-shared");
if (process.exitCode) process.exit(process.exitCode);
if (process.env.DEDICATED_DATABASE_URL) {
  await applyMigrations(process.env.DEDICATED_DATABASE_URL, "local-dedicated");
  if (process.exitCode) process.exit(process.exitCode);
}

const listed = await wrangler(["hyperdrive", "list"]);
const names = [];
try {
  const parsed = JSON.parse(listed.out);
  const rows = Array.isArray(parsed) ? parsed : [];
  for (const row of rows) if (row && row.name) names.push(String(row.name));
} catch {
  console.log("hyperdrive list was not json");
}
console.log("hyperdrive count", names.length);
console.log(names.join(", "));

const got = await wrangler(["hyperdrive", "get", HYPERDRIVE_ID]);
let live = "";
try {
  live = findUrl(JSON.parse(got.out));
} catch {
  live = findUrl(got.out);
}
if (!live) {
  console.log("live hyperdrive origin was not returned");
  process.exitCode = 1;
} else {
  await applyMigrations(live, "live-shared-hyperdrive");
}
if (got.err) console.log(redact(got.err).slice(0, 300));
