import pg from "pg";
import { describe, expect, it } from "vitest";
import { safeMessage } from "../../src/db";
import { testEmbed, vectorLiteral } from "../../src/embed";
import { SHARED_ORG_ID } from "../../src/policy-text";
import { loadLocalEnv } from "../../scripts/load-local-env.mjs";

loadLocalEnv();

function required(name: string): string {
  const value = (process.env[name] || "").trim();
  if (!value || value.includes("password@")) throw new Error(name + " must be set in the process environment");
  return value;
}

function planLines(rows: Record<string, unknown>[]): string[] {
  return rows.map((row) => String(row["QUERY PLAN"] ?? JSON.stringify(row)));
}

describe("explain a policy search", () => {
  it("prints the plan with and without a sequential scan", async () => {
    const client = new pg.Client({ connectionString: required("APP_DATABASE_URL") });
    client.on("error", () => console.error("database connection error"));
    await client.connect();
    const literal = vectorLiteral(testEmbed("discount for a returning customer"));
    try {
      await client.query("begin");
      await client.query("select set_config('app.tenant_id', $1, true)", [SHARED_ORG_ID]);
      const normal = await client.query(
        `explain select document_id, line, (1 - (embedding <=> $2::vector)) as similarity
         from sales.policy_passages
         where org_id = $1
         order by embedding <=> $2::vector
         limit 3`,
        [SHARED_ORG_ID, literal],
      );
      await client.query("set local enable_seqscan = off");
      const indexed = await client.query(
        `explain select document_id, line, (1 - (embedding <=> $2::vector)) as similarity
         from sales.policy_passages
         where org_id = $1
         order by embedding <=> $2::vector
         limit 3`,
        [SHARED_ORG_ID, literal],
      );
      await client.query("rollback");
      const normalPlan = planLines(normal.rows);
      const indexedPlan = planLines(indexed.rows);
      console.log("EXPLAIN at this size:\n" + normalPlan.join("\n"));
      console.log("EXPLAIN with sequential scan disabled:\n" + indexedPlan.join("\n"));
      expect(normalPlan.length).toBeGreaterThan(0);
      expect(indexedPlan.join("\n").toLowerCase()).toContain("index");
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw new Error(safeMessage(error));
    } finally {
      await client.end().catch(() => {});
    }
  }, 60000);
});
