import pg from "pg";
import fs from "node:fs";
import path from "node:path";

const connectionString = "postgresql://neondb_owner:npg_gnycbEzd41uJ@ep-sweet-fire-befp6lix.c-9.us-east-2.aws.neon.tech/neondb?sslmode=require&channel_binding=require";

const client = new pg.Client({ connectionString });
await client.connect();

try {
  // Create schema_migrations table if not exists
  await client.query("create table if not exists public.schema_migrations (filename text primary key, applied_at timestamptz not null default now())");

  // Get already applied migrations
  const done = new Set((await client.query("select filename from public.schema_migrations")).rows.map((row) => row.filename));

  // Apply 0013_events.sql
  const file = "0013_events.sql";
  if (done.has(file)) {
    console.log("skip", file);
  } else {
    const sql = fs.readFileSync(path.join("db", "migrations", file), "utf8");
    await client.query("begin");
    await client.query(sql);
    await client.query("insert into public.schema_migrations (filename) values ($1)", [file]);
    await client.query("commit");
    console.log("applied", file);
  }
} catch (error) {
  await client.query("rollback");
  console.error("FAILED", file, "-", error.message);
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}