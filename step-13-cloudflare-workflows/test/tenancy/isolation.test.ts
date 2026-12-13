import { beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { TenantRouteError, routeTenant } from "../../src/router";
import { readNote, readOrder, getCompanySettings, companyBrief } from "../../src/settings";
import { orderIdFromResourceUri, noteIdFromResourceUri } from "../../src/settings";
import { tenantKey } from "../../src/tenant";
import { assertNoForeignRows, readOrdersWithoutFilter } from "./leak-check";
import {
  DEDICATED_URL,
  ORG_A,
  ORG_B,
  SHARED_URL,
  USER_A,
  USER_B,
  insertCustomer,
  insertOrder,
  memoryKv,
  createSalesDb,
  migrateSales,
  openMapped,
  requestFor,
} from "./harness";

describe("shared and dedicated companies stay apart", () => {
  const databases = new Map<string, PGlite>();
  const open = openMapped(databases);

  beforeAll(async () => {
    const shared = createSalesDb();
    const dedicated = createSalesDb();
    const leaky = createSalesDb();
    await migrateSales(shared);
    await migrateSales(dedicated);
    await migrateSales(leaky);
    await leaky.exec("alter table sales.orders disable row level security");
    await leaky.exec("alter table sales.orders no force row level security");

    const aCustomer = await insertCustomer(shared, ORG_A, "Ayesha Shared", "ayesha.shared@a.example");
    const decoyCustomer = await insertCustomer(shared, ORG_B, "Shared Decoy", "decoy@b.example");
    await insertOrder(shared, ORG_A, 8001, aCustomer);
    await insertOrder(shared, ORG_B, 9001, decoyCustomer);
    await shared.query(
      "insert into public.tenants (org_id, tier, binding_name) values ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE')",
      [ORG_B],
    );

    const realCustomer = await insertCustomer(dedicated, ORG_B, "Dedicated Real", "real@b.example");
    await insertOrder(dedicated, ORG_B, 9001, realCustomer);

    const leakCustomerA = await insertCustomer(leaky, ORG_A, "Ayesha Shared", "ayesha.leak@a.example");
    const leakCustomerB = await insertCustomer(leaky, ORG_B, "Shared Decoy", "decoy.leak@b.example");
    await insertOrder(leaky, ORG_A, 8001, leakCustomerA);
    await insertOrder(leaky, ORG_B, 9001, leakCustomerB);

    databases.set(SHARED_URL, shared);
    databases.set(DEDICATED_URL, dedicated);
    databases.set("postgres://leaky.invalid/stockroom", leaky);
  }, 120000);

  function env() {
    return {
      HYPERDRIVE: { connectionString: SHARED_URL },
      HYPERDRIVE_ENTERPRISE: { connectionString: DEDICATED_URL },
    };
  }

  it("routes the enterprise company to its own database and fails closed otherwise", async () => {
    const dedicated = await routeTenant(env(), ORG_B, open);
    expect(dedicated.tier).toBe("dedicated");
    expect(dedicated.connectionString).toBe(DEDICATED_URL);
    const shared = await routeTenant(env(), ORG_A, open);
    expect(shared.tier).toBe("shared");
    expect(shared.connectionString).toBe(SHARED_URL);

    await expect(routeTenant({ HYPERDRIVE: { connectionString: SHARED_URL }, HYPERDRIVE_ENTERPRISE: { connectionString: SHARED_URL } }, ORG_B, open)).rejects.toBeInstanceOf(TenantRouteError);
    await expect(routeTenant({ HYPERDRIVE: { connectionString: SHARED_URL } }, ORG_B, open)).rejects.toBeInstanceOf(TenantRouteError);
  });

  it("does not return another company's order by a guessed id or resource URI", async () => {
    const companyA = requestFor(ORG_A, USER_A, "owner", "shared", SHARED_URL);
    const companyB = requestFor(ORG_B, USER_B, "admin", "dedicated", DEDICATED_URL);
    expect(await readOrder(companyA, 9001, open)).toBeNull();
    expect(await readOrder(companyA, 8001, open)).toMatchObject({ customer: "Ayesha Shared" });
    expect(await readOrder(companyB, 9001, open)).toMatchObject({ customer: "Dedicated Real" });
    expect(await readOrder(companyB, 8001, open)).toBeNull();

    const guessed = orderIdFromResourceUri("stockroom://orders/9001");
    expect(guessed).toBe(9001);
    expect(await readOrder(companyA, guessed!, open)).toBeNull();
  });

  it("keeps row-level security when the query has no company filter", async () => {
    const rows = await readOrdersWithoutFilter(SHARED_URL, ORG_A, open);
    expect(rows.length).toBeGreaterThan(0);
    expect(() => assertNoForeignRows(ORG_A, rows)).not.toThrow();
    expect(rows.every((row) => row.org_id === ORG_A)).toBe(true);
  });

  it("catches the planted leak when row-level security is turned off", async () => {
    const rows = await readOrdersWithoutFilter("postgres://leaky.invalid/stockroom", ORG_A, open);
    expect(rows.some((row) => String(row.org_id) === ORG_B)).toBe(true);
    expect(() => assertNoForeignRows(ORG_A, rows)).toThrow("cross-tenant rows returned");
  });

  it("does not read another company's KV key, including a guessed global key", async () => {
    const kv = memoryKv();
    kv.store.set("settings", "global-leak");
    kv.store.set(tenantKey({ orgId: ORG_B }, "settings"), JSON.stringify({
      currency: "USD",
      fiscal_year_start: 4,
      sales_threshold: "9.00",
      tier: "dedicated",
    }));
    kv.store.set(tenantKey({ orgId: ORG_B }, "note", "hello"), "note-from-b");

    const companyA = requestFor(ORG_A, USER_A, "owner", "shared", SHARED_URL);
    const settings = await getCompanySettings(companyA, kv, open);
    expect(settings.currency).toBe("PKR");
    expect(kv.store.get("settings")).toBe("global-leak");
    expect(kv.store.get(tenantKey({ orgId: ORG_A }, "settings"))).toContain("PKR");

    const noteId = noteIdFromResourceUri("stockroom://notes/hello");
    expect(noteId).toBe("hello");
    expect(await readNote(companyA, kv, noteId!)).toBeNull();
    expect(await readNote(requestFor(ORG_B, USER_B, "admin", "dedicated", DEDICATED_URL), kv, "hello")).toBe("note-from-b");
    expect(companyBrief()).not.toContain(ORG_A);
    expect(companyBrief()).not.toContain(ORG_B);
  });
});
