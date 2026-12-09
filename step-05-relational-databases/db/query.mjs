import fs from "node:fs";
import pg from "pg";

const sql = process.argv[2];
if (!sql) throw new Error('Use: node db/query.mjs "select 1"');

const line = fs.readFileSync(".dev.vars", "utf8").split(/\r?\n/).find((l) => l.startsWith("DATABASE_URL="));
if (!line) throw new Error("DATABASE_URL line .dev.vars mein nahi mili");
const client = new pg.Client({ connectionString: line.slice("DATABASE_URL=".length).trim() });
client.on("error", (e) => console.error("Database connection error:", e.message));
await client.connect();
const res = await client.query(sql);
console.table(res.rows);
await client.end();