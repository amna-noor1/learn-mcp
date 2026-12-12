import { forTenant, type Connector } from "./db";
import { routeTenant, type HyperdriveEnv } from "./router";
import { resolveIdentity, type D1Like, type MembershipClaims } from "./membership";
import { tenantEnvelope, type RequestTenant } from "./tenant";

export async function buildRequestTenant(
  env: HyperdriveEnv & { DB: D1Like },
  claims: MembershipClaims,
  open?: Connector,
): Promise<RequestTenant> {
  const identity = await resolveIdentity(env.DB, claims);
  const route = await routeTenant(env, identity.orgId, open);
  const requestId = crypto.randomUUID().replace(/-/g, "");
  const ctx: RequestTenant = {
    orgId: identity.orgId,
    userId: identity.userId,
    role: identity.role,
    tier: route.tier,
    connectionString: route.connectionString,
    binding: route.binding,
    requestId,
  };
  // The envelope is built on every request so later background work has one shape to copy.
  tenantEnvelope(ctx, requestId);
  return ctx;
}

export async function tierForCompany(env: HyperdriveEnv, orgId: string, open?: Connector): Promise<"shared" | "dedicated" | "unavailable"> {
  try {
    const route = await routeTenant(env, orgId, open);
    return route.tier;
  } catch {
    return "unavailable";
  }
}

export { forTenant };
