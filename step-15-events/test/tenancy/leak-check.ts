import { forTenant } from "../../src/db";
import type { Connector } from "../../src/db";

// Deliberately has no org_id predicate. Row-level security is the remaining barrier.
// This file stays under test/ so the production scanner never treats it as server SQL.
export const UNFILTERED_ORDERS = "select org_id, order_id from sales.orders";

export async function readOrdersWithoutFilter(
  connectionString: string,
  orgId: string,
  open: Connector,
): Promise<Record<string, unknown>[]> {
  return forTenant(connectionString, orgId, async (db) => {
    const result = await db.query(UNFILTERED_ORDERS);
    return result.rows;
  }, open);
}

export function assertNoForeignRows(orgId: string, rows: Record<string, unknown>[]): void {
  const foreign = rows.filter((row) => String(row.org_id) !== orgId);
  if (foreign.length > 0) throw new Error("cross-tenant rows returned");
}
