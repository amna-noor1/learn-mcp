// Sign-in data lives in D1 (SQLite). Business data lives in Neon.
// These queries use ? placeholders. The company id always comes from the verified
// session row, then membership is read again so a removal or demotion applies now.

export type D1Like = {
  prepare(query: string): {
    bind(...values: unknown[]): {
      first<T>(): Promise<T | null>;
      all<T>(): Promise<{ results: T[] }>;
      run(): Promise<unknown>;
    };
  };
};

export class TenantAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TenantAccessError";
  }
}

export type MembershipClaims = {
  sub?: unknown;
  sid?: unknown;
};

export type Identity = {
  userId: string;
  orgId: string;
  role: "owner" | "admin" | "member";
};

const ID = /^[A-Za-z0-9_-]{1,80}$/;

type SessionRow = { userId: string; activeOrganizationId: string | null };
type MemberRow = { role: string; metadata: string | null };

function isClosed(metadata: string | null): boolean {
  if (!metadata) return false;
  try {
    const parsed = JSON.parse(metadata) as { closed?: boolean };
    return parsed.closed === true;
  } catch {
    return false;
  }
}

function asRole(role: string): Identity["role"] | null {
  if (role === "owner" || role === "admin" || role === "member") return role;
  return null;
}

// sid is the OAuth access token's session claim. In this Better Auth version the
// OAuth provider sets it to session.id (not session.token). The company was written
// onto that session when the person connected. A tool cannot change it.
export async function resolveIdentity(db: D1Like, claims: MembershipClaims): Promise<Identity> {
  const userId = typeof claims.sub === "string" ? claims.sub : "";
  const sessionId = typeof claims.sid === "string" ? claims.sid : "";
  if (!ID.test(userId) || !ID.test(sessionId)) {
    throw new TenantAccessError("Sign in again and pick a company.");
  }

  const session = await db
    .prepare("SELECT userId, activeOrganizationId FROM session WHERE id = ?")
    .bind(sessionId)
    .first<SessionRow>();
  if (!session || session.userId !== userId || !session.activeOrganizationId || !ID.test(session.activeOrganizationId)) {
    throw new TenantAccessError("Sign in again and pick a company.");
  }

  const member = await db
    .prepare(
      `SELECT m.role as role, o.metadata as metadata
       FROM member m
       JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ? AND m.organizationId = ?`,
    )
    .bind(userId, session.activeOrganizationId)
    .first<MemberRow>();
  if (!member) throw new TenantAccessError("You are not a member of this company.");
  if (isClosed(member.metadata)) throw new TenantAccessError("This company is closed.");
  const role = asRole(String(member.role));
  if (!role) throw new TenantAccessError("You are not a member of this company.");
  return { userId, orgId: session.activeOrganizationId, role };
}

export type CompanyChoice = { id: string; name: string; role: string };

// Background work calls this with the user and company from the tenant envelope.
export async function memberRole(db: D1Like, userId: string, orgId: string): Promise<string | null> {
  if (!ID.test(userId) || !ID.test(orgId)) return null;
  const row = await db
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, orgId)
    .first<{ role: string }>();
  return row ? String(row.role) : null;
}

export async function listCompaniesForUser(db: D1Like, userId: string): Promise<CompanyChoice[]> {
  const rows = await db
    .prepare(
      `SELECT o.id as id, o.name as name, m.role as role
       FROM member m
       JOIN organization o ON o.id = m.organizationId
       WHERE m.userId = ?
       ORDER BY o.name`,
    )
    .bind(userId)
    .all<CompanyChoice>();
  return rows.results;
}

// Drops a company that was stored on this sign-in before the current connection.
// chooseCompany still refuses a session that already has one, so a posted id
// cannot switch a connection that has already chosen.
export async function clearCompanyChoice(db: D1Like, sessionId: string, userId: string): Promise<boolean> {
  if (!ID.test(sessionId) || !ID.test(userId)) return false;
  await db
    .prepare("UPDATE session SET activeOrganizationId = NULL WHERE id = ? AND userId = ?")
    .bind(sessionId, userId)
    .run();
  const saved = await db
    .prepare("SELECT activeOrganizationId FROM session WHERE id = ? AND userId = ?")
    .bind(sessionId, userId)
    .first<{ activeOrganizationId: string | null }>();
  return saved != null && saved.activeOrganizationId == null;
}

// Sets the company on a session that does not have one yet. A second call fails,
// so a later request cannot switch the company on this sign-in.
export async function chooseCompany(
  db: D1Like,
  sessionId: string,
  userId: string,
  orgId: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!ID.test(sessionId) || !ID.test(userId) || !ID.test(orgId)) {
    return { ok: false, message: "Choose one of your companies." };
  }
  const session = await db
    .prepare("SELECT userId, activeOrganizationId FROM session WHERE id = ?")
    .bind(sessionId)
    .first<SessionRow>();
  if (!session || session.userId !== userId) return { ok: false, message: "Sign in again and pick a company." };
  if (session.activeOrganizationId) {
    return { ok: false, message: "This connection already has a company. Sign in again to pick a different one." };
  }
  const member = await db
    .prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ?")
    .bind(userId, orgId)
    .first<{ role: string }>();
  if (!member) return { ok: false, message: "Choose one of your companies." };
  await db
    .prepare("UPDATE session SET activeOrganizationId = ? WHERE id = ? AND userId = ? AND activeOrganizationId IS NULL")
    .bind(orgId, sessionId, userId)
    .run();
  const saved = await db
    .prepare("SELECT activeOrganizationId FROM session WHERE id = ?")
    .bind(sessionId)
    .first<{ activeOrganizationId: string | null }>();
  if (saved?.activeOrganizationId !== orgId) return { ok: false, message: "Choose one of your companies." };
  return { ok: true };
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function cleanEmail(email: string): string | null {
  const value = email.trim().toLowerCase();
  if (value.length > 200 || !EMAIL.test(value)) return null;
  return value;
}

export async function inviteMember(
  db: D1Like,
  ctx: { orgId: string; userId: string; role: string },
  email: string,
  role: "admin" | "member",
): Promise<{ ok: true; invitationId: string } | { ok: false; message: string }> {
  if (ctx.role !== "owner" && ctx.role !== "admin") {
    return { ok: false, message: "Only an owner or admin can invite someone." };
  }
  const address = cleanEmail(email);
  if (!address) return { ok: false, message: "Enter an email address." };
  if (role !== "admin" && role !== "member") return { ok: false, message: "Invite someone as admin or member." };

  const existingUser = await db
    .prepare("SELECT id FROM user WHERE lower(email) = ?")
    .bind(address)
    .first<{ id: string }>();
  if (existingUser) {
    const already = await db
      .prepare("SELECT id FROM member WHERE organizationId = ? AND userId = ?")
      .bind(ctx.orgId, existingUser.id)
      .first<{ id: string }>();
    if (already) return { ok: false, message: "That person is already in this company." };
  }

  const pending = await db
    .prepare("SELECT id FROM invitation WHERE organizationId = ? AND lower(email) = ? AND status = 'pending'")
    .bind(ctx.orgId, address)
    .first<{ id: string }>();
  if (pending) return { ok: true, invitationId: pending.id };

  const invitationId = crypto.randomUUID().replace(/-/g, "");
  const now = new Date();
  const expires = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
  await db
    .prepare(
      `INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId)
       VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
    )
    .bind(invitationId, ctx.orgId, address, role, expires, now.toISOString(), ctx.userId)
    .run();
  return { ok: true, invitationId };
}

export async function acceptInvitation(
  db: D1Like,
  user: { id: string; email: string; emailVerified: boolean },
  invitationId: string,
): Promise<{ ok: true; companyName: string } | { ok: false; message: string }> {
  if (!user.emailVerified) return { ok: false, message: "Verify your email before accepting an invitation." };
  if (!ID.test(invitationId) && !/^[a-f0-9]{32}$/.test(invitationId)) {
    return { ok: false, message: "This invitation is not valid." };
  }
  const invite = await db
    .prepare("SELECT id, organizationId, email, role, status, expiresAt FROM invitation WHERE id = ?")
    .bind(invitationId)
    .first<{ id: string; organizationId: string; email: string; role: string | null; status: string; expiresAt: string }>();
  if (!invite || invite.status !== "pending") return { ok: false, message: "This invitation is not valid." };
  if (new Date(invite.expiresAt).getTime() < Date.now()) return { ok: false, message: "This invitation has expired." };
  if (invite.email.trim().toLowerCase() !== user.email.trim().toLowerCase()) {
    return { ok: false, message: "This invitation was sent to a different email." };
  }
  const org = await db
    .prepare("SELECT name, metadata FROM organization WHERE id = ?")
    .bind(invite.organizationId)
    .first<{ name: string; metadata: string | null }>();
  if (!org || isClosed(org.metadata)) return { ok: false, message: "This invitation is not valid." };

  const role = invite.role === "admin" ? "admin" : "member";
  const already = await db
    .prepare("SELECT id FROM member WHERE organizationId = ? AND userId = ?")
    .bind(invite.organizationId, user.id)
    .first<{ id: string }>();
  if (!already) {
    await db
      .prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)")
      .bind(crypto.randomUUID().replace(/-/g, ""), invite.organizationId, user.id, role, new Date().toISOString())
      .run();
  }
  await db.prepare("UPDATE invitation SET status = 'accepted' WHERE id = ?").bind(invite.id).run();
  return { ok: true, companyName: org.name };
}

export async function removeMember(
  db: D1Like,
  ctx: { orgId: string; userId: string; role: string },
  email: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (ctx.role !== "owner" && ctx.role !== "admin") {
    return { ok: false, message: "Only an owner or admin can remove someone." };
  }
  const address = cleanEmail(email);
  if (!address) return { ok: false, message: "Enter an email address." };
  const target = await db
    .prepare(
      `SELECT u.id as id, m.role as role
       FROM user u
       JOIN member m ON m.userId = u.id
       WHERE m.organizationId = ? AND lower(u.email) = ?`,
    )
    .bind(ctx.orgId, address)
    .first<{ id: string; role: string }>();
  // Same sentence when the person is missing and when they belong to another company.
  if (!target) return { ok: false, message: "Member was not found." };
  if (target.id === ctx.userId) return { ok: false, message: "You cannot remove yourself." };
  if (target.role === "owner") {
    const owners = await db
      .prepare("SELECT id FROM member WHERE organizationId = ? AND role = 'owner'")
      .bind(ctx.orgId)
      .all<{ id: string }>();
    if (owners.results.length <= 1) return { ok: false, message: "The last owner cannot be removed." };
  }
  await db.prepare("DELETE FROM member WHERE organizationId = ? AND userId = ?").bind(ctx.orgId, target.id).run();
  return { ok: true };
}

export async function closeCompany(
  db: D1Like,
  ctx: { orgId: string; userId: string; role: string },
  confirmName: string,
): Promise<{ ok: true } | { ok: false; message: string }> {
  if (ctx.role !== "owner") return { ok: false, message: "Only an owner can close this company." };
  const org = await db
    .prepare("SELECT name FROM organization WHERE id = ?")
    .bind(ctx.orgId)
    .first<{ name: string }>();
  if (!org || org.name !== confirmName.trim()) {
    return { ok: false, message: "Type the company name to confirm." };
  }
  await db.prepare("UPDATE organization SET metadata = ? WHERE id = ?").bind(JSON.stringify({ closed: true }), ctx.orgId).run();
  return { ok: true };
}
