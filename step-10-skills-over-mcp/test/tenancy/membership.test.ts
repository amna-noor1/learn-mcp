import { describe, expect, it } from "vitest";
import { acceptInvitation, chooseCompany, inviteMember, removeMember, resolveIdentity, TenantAccessError } from "../../src/membership";
import { updateCompanySettings } from "../../src/settings";
import { ORG_A, ORG_B, SHARED_URL, USER_A, USER_B, authDb, memoryKv, requestFor, seedAuth } from "./harness";

describe("membership is checked again on every call", () => {
  it("refuses a removed member, a demoted admin, and a company the person does not belong to", async () => {
    const { raw, d1 } = authDb();
    seedAuth(raw);

    await expect(resolveIdentity(d1, { sub: USER_A, sid: "sessionA" })).resolves.toMatchObject({
      orgId: ORG_A,
      role: "owner",
    });

    raw.prepare("delete from member where userId = ? and organizationId = ?").run(USER_A, ORG_A);
    await expect(resolveIdentity(d1, { sub: USER_A, sid: "sessionA" })).rejects.toBeInstanceOf(TenantAccessError);
    raw.prepare("insert into member (id, organizationId, userId, role, createdAt) values ('memberA2', ?, ?, 'admin', '2026-12-10T00:00:00.000Z')").run(ORG_A, USER_A);

    const admin = requestFor(ORG_A, USER_A, "admin", "shared", SHARED_URL);
    const kv = memoryKv();
    const open = async () => {
      throw new Error("settings must not be written for a member");
    };
    raw.prepare("update member set role = 'member' where userId = ? and organizationId = ?").run(USER_A, ORG_A);
    const demoted = await updateCompanySettings(
      { ...admin, role: "member" },
      kv,
      { currency: "USD", fiscal_year_start: 4, sales_threshold: 10 },
      open,
    );
    expect(demoted.ok).toBe(false);

    const fresh = authDb();
    seedAuth(fresh.raw);
    fresh.raw.prepare(
      "insert into session (id, expiresAt, token, createdAt, updatedAt, userId, activeOrganizationId) values ('sessionNew', '2099-01-01T00:00:00.000Z', 'tokenNew', '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z', ?, null)",
    ).run(USER_A);
    const other = await chooseCompany(fresh.d1, "sessionNew", USER_A, ORG_B);
    expect(other.ok).toBe(false);
    const own = await chooseCompany(fresh.d1, "sessionNew", USER_A, ORG_A);
    expect(own.ok).toBe(true);
    const again = await chooseCompany(fresh.d1, "sessionNew", USER_A, ORG_A);
    expect(again.ok).toBe(false);
  });

  it("invites only through the signed-in company and accepts only a matching verified email", async () => {
    const { raw, d1 } = authDb();
    seedAuth(raw);
    const invited = await inviteMember(d1, { orgId: ORG_A, userId: USER_A, role: "owner" }, "sara@a.example", "member");
    expect(invited.ok).toBe(true);
    if (!invited.ok) return;

    const wrong = await acceptInvitation(d1, { id: USER_B, email: "bilal@b.example", emailVerified: true }, invited.invitationId);
    expect(wrong.ok).toBe(false);
    const unverified = await acceptInvitation(d1, { id: "userSara", email: "sara@a.example", emailVerified: false }, invited.invitationId);
    expect(unverified.ok).toBe(false);

    raw.prepare(
      "insert into \"user\" (id, name, email, emailVerified, createdAt, updatedAt) values ('userSara', 'Sara', 'sara@a.example', 1, '2026-12-10T00:00:00.000Z', '2026-12-10T00:00:00.000Z')",
    ).run();
    const accepted = await acceptInvitation(d1, { id: "userSara", email: "sara@a.example", emailVerified: true }, invited.invitationId);
    expect(accepted.ok).toBe(true);

    const removed = await removeMember(d1, { orgId: ORG_A, userId: USER_A, role: "owner" }, "sara@a.example");
    expect(removed.ok).toBe(true);
    const missing = await removeMember(d1, { orgId: ORG_A, userId: USER_A, role: "owner" }, "bilal@b.example");
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.message).toBe("Member was not found.");
  });
});
