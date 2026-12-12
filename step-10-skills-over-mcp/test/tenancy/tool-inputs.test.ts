import { describe, expect, it } from "vitest";
import { tenantToolInputs } from "../../src/tenant-tools";

describe("tool inputs", () => {
  it("rejects a company id or a user id on every company tool", () => {
    for (const [name, schema] of Object.entries(tenantToolInputs)) {
      const extra = schema.safeParse({ org_id: "orgBdedicated", user_id: "userBadmin01", organizationId: "orgBdedicated" });
      expect(extra.success, name).toBe(false);
    }
    const named = tenantToolInputs.update_company_settings.safeParse({
      currency: "PKR",
      fiscal_year_start: 1,
      sales_threshold: 10,
      companyId: "orgBdedicated",
    });
    expect(named.success).toBe(false);
  });
});
