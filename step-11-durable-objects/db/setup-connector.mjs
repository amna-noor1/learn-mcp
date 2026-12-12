import pg from "pg";
import { pathToFileURL } from "node:url";
import { redact, requiredSecret } from "./secrets.mjs";

// Sets the stockroom_app password on one database. The password comes from
// STOCKROOM_APP_PASSWORD. Nothing is written to .dev.vars or .dev.vars.example,
// and the password is never printed.

export async function setConnectorPassword(databaseUrl, password) {
  if (!/^[0-9a-f]{48}$/.test(password)) {
    throw new Error("connector password must be 48 hex characters");
  }
  const client = new pg.Client({ connectionString: databaseUrl });
  client.on("error", () => console.error("Database connection error"));
  await client.connect();
  try {
    const quoted = await client.query("select quote_literal($1)::text as literal", [password]);
    const literal = quoted.rows[0].literal;
    if (!/^'[0-9a-f]{48}'$/.test(literal)) {
      throw new Error("could not quote the password");
    }
    await client.query(`alter role stockroom_app password ${literal}`);
  } finally {
    await client.end().catch(() => {});
  }
}

export function connectorUrl(ownerUrl, password) {
  const url = new URL(ownerUrl);
  url.username = "stockroom_app";
  url.password = password;
  if (url.username !== "stockroom_app") {
    throw new Error("could not build the connector connection string");
  }
  return url.href;
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  const which = process.argv[2] || "shared";
  const sourceName = which === "dedicated" ? "DEDICATED_DATABASE_URL" : "DATABASE_URL";
  if (which !== "shared" && which !== "dedicated") {
    console.error("Use: node db/setup-connector.mjs shared|dedicated");
    process.exitCode = 1;
  } else {
    try {
      await setConnectorPassword(requiredSecret(sourceName), requiredSecret("STOCKROOM_APP_PASSWORD"));
      console.log("Connector role password set");
    } catch (error) {
      const message = redact(error instanceof Error ? error.message : error);
      if (/stockroom_app/.test(message) && /does not exist/i.test(message)) {
        console.error("FAILED: run migrations first");
      } else if (message === "could not quote the password" || message.endsWith("process environment")) {
        console.error("FAILED:", message);
      } else {
        console.error("FAILED: could not set the connector role password");
      }
      process.exitCode = 1;
    }
  }
}
