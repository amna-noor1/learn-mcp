// One tenant context per request. Tools receive this object. They never read a company
// or user id from model input. The id checks keep KV keys and object names from
// escaping their prefix (a colon inside an id would make two companies share a key).

const ID = /^[A-Za-z0-9_-]{1,80}$/;
const PART = /^[a-z0-9_-]{1,40}$/;

export type TenantRole = "owner" | "admin" | "member";
export type TenantTier = "shared" | "dedicated";

export type TenantContext = {
  orgId: string;
  userId: string;
  role: TenantRole;
  tier: TenantTier;
};

export type RequestTenant = TenantContext & {
  connectionString: string;
  binding: string;
  requestId: string;
};

// Carried on later queue messages, Workflow params, tasks and events.
// The handler re-checks membership before it writes. It does not trust this snapshot.
export type TenantEnvelope = {
  orgId: string;
  userId: string;
  requestId: string;
};

export function isTenantId(value: string): boolean {
  return ID.test(value);
}

export function isAdmin(role: string): boolean {
  return role === "owner" || role === "admin";
}

export function tenantKey(ctx: { orgId: string }, ...parts: string[]): string {
  if (!isTenantId(ctx.orgId)) throw new Error("Invalid company");
  if (parts.length === 0 || parts.some((part) => !PART.test(part))) throw new Error("Invalid key");
  return ["org", ctx.orgId, ...parts].join(":");
}

// Company-wide objects use the company id only. Per-user objects add the user id.
// Both ids come from the verified tenant context, never from tool input.
export function tenantObjectName(ctx: { orgId: string; userId: string }, scope: "user" | "company" = "user"): string {
  if (!isTenantId(ctx.orgId) || !isTenantId(ctx.userId)) throw new Error("Invalid tenant");
  if (scope === "company") return `org:${ctx.orgId}`;
  return `org:${ctx.orgId}:user:${ctx.userId}`;
}

export function tenantEnvelope(ctx: { orgId: string; userId: string }, requestId: string): TenantEnvelope {
  if (!isTenantId(ctx.orgId) || !isTenantId(ctx.userId) || !isTenantId(requestId)) throw new Error("Invalid envelope");
  return { orgId: ctx.orgId, userId: ctx.userId, requestId };
}

export async function recheckAuthority(
  envelope: TenantEnvelope,
  lookup: (userId: string, orgId: string) => Promise<string | null>,
): Promise<{ ok: true; role: string } | { ok: false; reason: string }> {
  const role = await lookup(envelope.userId, envelope.orgId);
  if (!role) return { ok: false, reason: "membership ended" };
  return { ok: true, role };
}
