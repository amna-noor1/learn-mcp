import { describe, expect, it } from "vitest";
import { recheckAuthority, tenantEnvelope, tenantKey, tenantObjectName } from "../../src/tenant";
import { ORG_A, ORG_B, USER_A } from "./harness";

describe("tenant helpers", () => {
  it("builds a company-prefixed KV key and rejects a bare key", () => {
    expect(tenantKey({ orgId: ORG_A }, "settings")).toBe(`org:${ORG_A}:settings`);
    expect(tenantKey({ orgId: ORG_A }, "note", "hello")).toBe(`org:${ORG_A}:note:hello`);
    expect(() => tenantKey({ orgId: ORG_A })).toThrow("Invalid key");
    expect(() => tenantKey({ orgId: "org:other" }, "settings")).toThrow("Invalid company");
  });

  it("names durable objects from the verified company and user", () => {
    expect(tenantObjectName({ orgId: ORG_A, userId: USER_A })).toBe(`org:${ORG_A}:user:${USER_A}`);
    expect(tenantObjectName({ orgId: ORG_A, userId: USER_A }, "company")).toBe(`org:${ORG_A}`);
    expect(tenantObjectName({ orgId: ORG_A, userId: USER_A })).not.toContain(ORG_B);
  });

  it("builds an envelope and re-checks membership before a later write", async () => {
    const envelope = tenantEnvelope({ orgId: ORG_A, userId: USER_A }, "request0001");
    expect(envelope).toEqual({ orgId: ORG_A, userId: USER_A, requestId: "request0001" });
    await expect(recheckAuthority(envelope, async () => "admin")).resolves.toEqual({ ok: true, role: "admin" });
    await expect(recheckAuthority(envelope, async () => null)).resolves.toEqual({ ok: false, reason: "membership ended" });
  });
});
