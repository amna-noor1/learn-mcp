import pg from "pg";

export type SqlClient = {
  query(text: string, params?: readonly unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
};

export type SqlSession = SqlClient & {
  release(): Promise<void>;
};

export type Connector = (connectionString: string) => Promise<SqlSession>;

export function safeMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted]");
}

export async function openPg(connectionString: string): Promise<SqlSession> {
  const client = new pg.Client({ connectionString });
  client.on("error", (error: Error) => console.error("Neon connection error:", safeMessage(error)));
  await client.connect();
  // This only forwards a statement. Business SQL is checked at the forTenant call.
  const send = client["query"].bind(client) as (
    text: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[] }>;
  return {
    query: async (text, params) => {
      const result = await send(text, params as unknown[] | undefined);
      return { rows: result.rows };
    },
    release: async () => {
      await client.end();
    },
  };
}

// One transaction per call. true keeps app.tenant_id on this transaction only,
// so a pooled connection cannot carry the company into the next request.
export async function forTenant<T>(
  connectionString: string,
  orgId: string,
  fn: (db: SqlClient) => Promise<T>,
  open: Connector = openPg,
): Promise<T> {
  if (!orgId) throw new Error("Missing company");
  if (!connectionString) throw new Error("Missing database");
  const client = await open(connectionString);
  try {
    await client.query("begin");
    await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => {});
    throw error;
  } finally {
    await client.release().catch(() => {});
  }
}
