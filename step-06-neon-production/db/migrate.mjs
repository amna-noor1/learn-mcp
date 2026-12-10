import fs from "node:fs";
import path from "node:path";
import pg from "pg";

const line = fs.readFileSync(".dev.vars", "utf8").split(/\r?\n/).find((l) => l.startsWith("DATABASE_URL="));
if (!line) throw new Error("DATABASE_URL line .dev.vars mein nahi mili");

const client = new pg.Client({ connectionString: line.slice("DATABASE_URL=".length).trim() });
// A dropped connection is logged instead of crashing with an unhandled error.
client.on("error", (e) => console.error("Database connection error:", e.message));
await client.connect();

// This table remembers which migration files already ran.
await client.query(
  "create table if not exists public.schema_migrations (filename text primary key, applied_at timestamptz not null default now())",
);

const dir = path.join("db", "migrations");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const done = new Set((await client.query("select filename from public.schema_migrations")).rows.map((r) => r.filename));

for (const file of files) {
  if (done.has(file)) {
    console.log("skip   ", file);
    continue;
  }
  const sql = fs.readFileSync(path.join(dir, file), "utf8");
  try {
    await client.query("begin");
    await client.query(sql);
    await client.query("insert into public.schema_migrations (filename) values ($1)", [file]);
    await client.query("commit");
    console.log("applied", file);
  } catch (e) {
    await client.query("rollback");
    console.error("FAILED ", file, "-", e.message);
    process.exitCode = 1;
    break;
  }
}

await client.end();