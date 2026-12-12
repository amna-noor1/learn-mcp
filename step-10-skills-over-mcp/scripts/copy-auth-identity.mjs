import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { redact } from "../db/secrets.mjs";

// Copies users, organizations, and memberships from the step 08 auth database
// into this step's database. Sessions, tokens, consents, oauth clients, SSO
// config, and jwks are not copied. Nothing from a row is printed.

const SOURCE = "learn-mcp-step-09-auth";
const TARGET = "learn-mcp-step-10-auth";
const TABLES = [
  {
    name: "user",
    columns: ["id", "name", "email", "emailVerified", "image", "createdAt", "updatedAt"],
  },
  {
    name: "account",
    columns: ["id", "accountId", "providerId", "userId", "accessToken", "refreshToken", "idToken", "accessTokenExpiresAt", "refreshTokenExpiresAt", "scope", "password", "createdAt", "updatedAt"],
    blank: ["accessToken", "refreshToken", "idToken"],
  },
  {
    name: "organization",
    columns: ["id", "name", "slug", "logo", "createdAt", "metadata"],
  },
  {
    name: "member",
    columns: ["id", "organizationId", "userId", "role", "createdAt"],
  },
  {
    name: "invitation",
    columns: ["id", "organizationId", "email", "role", "status", "expiresAt", "createdAt", "inviterId"],
  },
];

function run(args) {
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

function resultsOf(payload) {
  const parsed = JSON.parse(payload);
  const blocks = Array.isArray(parsed) ? parsed : parsed.result || [parsed];
  const rows = [];
  for (const block of blocks) {
    if (Array.isArray(block?.results)) rows.push(...block.results);
  }
  return rows;
}

function sqlString(value) {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "null";
  if (typeof value === "boolean") return value ? "1" : "0";
  return "'" + String(value).replaceAll("'", "''") + "'";
}

async function query(database, sql) {
  const response = await run(["d1", "execute", database, "--remote", "--json", "--command", sql]);
  if (response.code !== 0) throw new Error(database + " query failed: " + redact(response.err).slice(0, 300));
  return resultsOf(response.out);
}

const file = path.resolve(".wrangler", "copy-identity.sql");
fs.mkdirSync(path.dirname(file), { recursive: true });
try {
  const statements = ["pragma foreign_keys = off;"];
  for (const table of TABLES) {
    const rows = await query(SOURCE, `select ${table.columns.map((column) => `"${column}"`).join(", ")} from "${table.name}"`);
    console.log(table.name, rows.length);
    for (const row of rows) {
      const values = table.columns.map((column) => (table.blank?.includes(column) ? "null" : sqlString(row[column])));
      const columns = table.columns.map((column) => `"${column}"`).join(", ");
      statements.push(`insert or ignore into "${table.name}" (${columns}) values (${values.join(", ")});`);
    }
  }
  fs.writeFileSync(file, statements.join("\n") + "\n");
  const applied = await run(["d1", "execute", TARGET, "--remote", "--file", file]);
  if (applied.code !== 0) throw new Error("identity copy failed: " + redact(applied.err).slice(0, 300));
  const counts = await query(
    TARGET,
    `select 'user' as t, count(*) as n from "user"
     union all select 'session', count(*) from session
     union all select 'jwks', count(*) from jwks
     union all select 'organization', count(*) from organization
     union all select 'member', count(*) from member
     union all select 'oauthConsent', count(*) from oauthConsent`,
  );
  for (const row of counts) console.log(row.t, row.n);
  const names = await query(TARGET, `select name from organization order by name`);
  console.log("companies", names.map((row) => row.name).join(", ") || "(none)");
  if (counts.some((row) => row.t === "jwks" && Number(row.n) !== 0)) throw new Error("jwks was not left empty");
  if (counts.some((row) => row.t === "session" && Number(row.n) !== 0)) throw new Error("sessions were not left empty");
} finally {
  fs.rmSync(file, { force: true });
}
