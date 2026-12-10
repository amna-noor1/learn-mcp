import crypto from "node:crypto";
import fs from "node:fs";
import pg from "pg";

// Run from the step folder, after npm run migrate. Prints one line, never the password.
const PLACEHOLDER = "postgresql://stockroom_app:password@host/dbname?sslmode=require";

function readVar(name) {
  const line = fs.readFileSync(".dev.vars", "utf8").split(/\r?\n/).find((l) => l.startsWith(name + "="));
  if (!line) throw new Error(name + " line .dev.vars mein nahi mili");
  return line.slice(name.length + 1).trim();
}

// Replace or append one KEY=value line. The value is never logged.
function upsertLine(file, key, value) {
  const raw = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const nl = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.split(/\r?\n/);
  const prefix = key + "=";
  let found = false;
  const next = [];
  for (const line of lines) {
    if (line.startsWith(prefix)) {
      next.push(prefix + value);
      found = true;
    } else {
      next.push(line);
    }
  }
  if (next.length && next[next.length - 1] === "") next.pop();
  if (!found) next.push(prefix + value);
  fs.writeFileSync(file, next.join(nl) + nl);
}

let client;
try {
  const databaseUrl = readVar("DATABASE_URL");
  const ownerUrl = new URL(databaseUrl);

  // Hex avoids quotes and URL symbols. ALTER ROLE does not accept a $1 parameter,
  // so the server quotes it and this script never prints the statement.
  const password = crypto.randomBytes(24).toString("hex");

  client = new pg.Client({ connectionString: databaseUrl });
  client.on("error", () => console.error("Database connection error"));
  await client.connect();

  const quoted = await client.query("select quote_literal($1)::text as literal", [password]);
  const literal = quoted.rows[0].literal;
  if (!/^'[0-9a-f]{48}'$/.test(literal)) {
    throw new Error("could not quote the password");
  }
  await client.query(`alter role stockroom_app password ${literal}`);

  const appUrl = new URL(ownerUrl);
  appUrl.username = "stockroom_app";
  appUrl.password = password;
  if (appUrl.username !== "stockroom_app") {
    throw new Error("could not build the connector connection string");
  }

  // .dev.vars gets the real URL. The example gets a fake one, never this password.
  upsertLine(".dev.vars", "APP_DATABASE_URL", appUrl.href);
  upsertLine(".dev.vars.example", "APP_DATABASE_URL", PLACEHOLDER);
  console.log("Connector role password set");
} catch (e) {
  const message = String(e && e.message ? e.message : e).replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]");
  if (message === "could not quote the password" || message.endsWith("nahi mili")) {
    console.error("FAILED:", message);
  } else if (/stockroom_app/.test(message) && /does not exist/i.test(message)) {
    console.error("FAILED: run npm run migrate first");
  } else {
    console.error("FAILED: could not set the connector role password");
  }
  process.exitCode = 1;
} finally {
  if (client) await client.end().catch(() => {});
}
