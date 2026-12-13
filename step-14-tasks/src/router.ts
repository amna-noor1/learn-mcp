import { forTenant, type Connector } from "./db";

export const SHARED_BINDING = "HYPERDRIVE";
export const DEDICATED_BINDING = "HYPERDRIVE_ENTERPRISE";

export class TenantRouteError extends Error {
  constructor() {
    super("This company's database is not available.");
    this.name = "TenantRouteError";
  }
}

export type HyperdriveEnv = {
  HYPERDRIVE?: { connectionString?: string };
  HYPERDRIVE_ENTERPRISE?: { connectionString?: string };
};

export type TenantRoute = {
  tier: "shared" | "dedicated";
  binding: string;
  connectionString: string;
};

function connectionString(env: HyperdriveEnv, binding: string): string {
  if (binding === SHARED_BINDING) return env.HYPERDRIVE?.connectionString ?? "";
  if (binding === DEDICATED_BINDING) return env.HYPERDRIVE_ENTERPRISE?.connectionString ?? "";
  return "";
}

// The registry is always read from the shared database, one company at a time.
// A dedicated company that has no working Hyperdrive config fails closed.
// It is never sent to the shared database instead.
export async function routeTenant(env: HyperdriveEnv, orgId: string, open?: Connector): Promise<TenantRoute> {
  const shared = connectionString(env, SHARED_BINDING);
  if (!shared) throw new TenantRouteError();

  const row = await forTenant(
    shared,
    orgId,
    async (db) => {
      const result = await db.query(
        "select tier, binding_name from public.tenants where org_id = $1",
        [orgId],
      );
      return result.rows[0] ?? null;
    },
    open,
  );

  if (!row) {
    return { tier: "shared", binding: SHARED_BINDING, connectionString: shared };
  }

  const tier = String(row.tier);
  const binding = String(row.binding_name);
  if (tier === "shared") {
    if (binding !== SHARED_BINDING) throw new TenantRouteError();
    return { tier: "shared", binding: SHARED_BINDING, connectionString: shared };
  }
  if (tier !== "dedicated" || binding !== DEDICATED_BINDING) throw new TenantRouteError();

  const dedicated = connectionString(env, DEDICATED_BINDING);
  // Same string would mean the enterprise company is quietly on the shared database.
  if (!dedicated || dedicated === shared) throw new TenantRouteError();
  return { tier: "dedicated", binding: DEDICATED_BINDING, connectionString: dedicated };
}
