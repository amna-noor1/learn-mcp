import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";

// Creates the Hyperdrive config with query caching off, using APP_DATABASE_URL
// from .dev.vars. Prints the id only. Never prints the connection string.
// Run from the step folder: node scripts/create-hyperdrive.mjs

const require = createRequire(import.meta.url);
const PLACEHOLDER = "REPLACE_WITH_HYPERDRIVE_ID";

function readVar(name) {
  const line = fs.readFileSync(".dev.vars", "utf8").split(/\r?\n/).find((l) => l.startsWith(name + "="));
  if (!line) throw new Error(name + " is missing from .dev.vars");
  return line.slice(name.length + 1).trim();
}

function redact(text, secret) {
  let out = String(text);
  if (secret) out = out.split(secret).join("[redacted]");
  return out
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]")
    .replace(/"password"\s*:\s*"[^"]*"/gi, '"password":"[redacted]"');
}

function extractId(text) {
  const labeled = text.match(/"id"\s*:\s*"([0-9a-fA-F-]{32,36})"/);
  if (labeled) return labeled[1];
  const loose = text.match(/\b([0-9a-fA-F]{32})\b/);
  return loose ? loose[1] : "";
}

function saveId(id) {
  const file = "wrangler.jsonc";
  const raw = fs.readFileSync(file, "utf8");
  if (!raw.includes(PLACEHOLDER)) {
    console.log("Hyperdrive id: " + id);
    console.log("wrangler.jsonc has no " + PLACEHOLDER + " placeholder, so it was left unchanged.");
    return;
  }
  fs.writeFileSync(file, raw.replace(PLACEHOLDER, id));
  console.log("Hyperdrive id: " + id);
  console.log("Saved that id in wrangler.jsonc.");
}

let connectionString = "";
try {
  connectionString = readVar("APP_DATABASE_URL");
  const parsed = new URL(connectionString);
  if (parsed.username !== "stockroom_app") {
    throw new Error("APP_DATABASE_URL must use the stockroom_app user");
  }
  // Hyperdrive pools connections itself. The Neon pooler host would pool twice.
  if (parsed.hostname.includes("-pooler")) {
    throw new Error("APP_DATABASE_URL uses the Neon pooler host. Hyperdrive needs the direct host, without -pooler in the host name.");
  }

  const pkgPath = require.resolve("wrangler/package.json");
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  const binRel = typeof pkg.bin === "string" ? pkg.bin : pkg.bin.wrangler;
  const bin = path.join(path.dirname(pkgPath), binRel);

  const child = spawn(
    process.execPath,
    [bin, "hyperdrive", "create", "learn-mcp-step-06", "--connection-string", connectionString, "--caching-disabled"],
    { cwd: process.cwd(), env: process.env, windowsHide: true },
  );

  let out = "";
  let err = "";
  child.stdout.on("data", (chunk) => {
    out += chunk;
  });
  child.stderr.on("data", (chunk) => {
    err += chunk;
  });
  child.on("error", () => {
    console.error("FAILED: could not start wrangler");
    process.exitCode = 1;
  });
  child.on("close", (code) => {
    const secret = connectionString;
    if (code !== 0) {
      console.error("FAILED: Hyperdrive was not created.");
      const safe = redact(err || out, secret).trim();
      if (safe) console.error(safe.split(/\r?\n/).slice(-10).join("\n"));
      process.exitCode = 1;
      return;
    }
    const id = extractId(out) || extractId(err);
    if (!id) {
      console.error("FAILED: Hyperdrive answered, but no id was found. The connection string was not printed.");
      process.exitCode = 1;
      return;
    }
    saveId(id);
  });
} catch (e) {
  const message = redact(e && e.message ? e.message : e, connectionString);
  if (/Cannot find module/.test(message)) console.error("FAILED: run npm install in this step folder first");
  else if (/missing from \.dev\.vars|stockroom_app|pooler host/.test(message)) console.error("FAILED:", message);
  else console.error("FAILED: could not create the Hyperdrive config");
  process.exitCode = 1;
}
