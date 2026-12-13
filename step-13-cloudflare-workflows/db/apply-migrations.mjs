import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { redact } from "./secrets.mjs";

// Applies db/migrations to one database. The connection string is never printed.
export async function applyMigrations(connectionString, label = "database") {
  const client = new pg.Client({ connectionString });
  client.on("error", () => console.error(label + ": database connection error"));
  await client.connect();
  try {
    await client.query(
      "create table if not exists public.schema_migrations (filename text primary key, applied_at timestamptz not null default now())",
    );
    const dir = path.join("db", "migrations");
    const files = fs.readdirSync(dir).filter((file) => file.endsWith(".sql")).sort();
    const done = new Set((await client.query("select filename from public.schema_migrations")).rows.map((row) => row.filename));
    for (const file of files) {
      if (done.has(file)) {
        console.log(label, "skip   ", file);
        continue;
      }
      const sql = fs.readFileSync(path.join(dir, file), "utf8");
      try {
        await client.query("begin");
        await client.query(sql);
        await client.query("insert into public.schema_migrations (filename) values ($1)", [file]);
        await client.query("commit");
        console.log(label, "applied", file);
      } catch (error) {
        await client.query("rollback");
        console.error(label, "FAILED ", file, "-", redact(error instanceof Error ? error.message : error));
        process.exitCode = 1;
        break;
      }
    }
  } finally {
    await client.end().catch(() => {});
  }
}
