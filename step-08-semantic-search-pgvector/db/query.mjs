import pg from "pg";
import { redact, requiredSecret } from "./secrets.mjs";

const sql = process.argv[2];
if (!sql) throw new Error('Use: node db/query.mjs "select 1"');

const client = new pg.Client({ connectionString: requiredSecret("DATABASE_URL") });
client.on("error", (e) => console.error("Database connection error:", redact(e.message)));
try {
  await client.connect();
  const res = await client.query(sql);
  console.table(res.rows);
} catch (e) {
  console.error("FAILED:", redact(e instanceof Error ? e.message : e));
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}