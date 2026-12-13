import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import type { Connector, SqlSession } from "../../src/db";
import type { D1Like } from "../../src/membership";
import type { KvLike } from "../../src/settings";
import type { RequestTenant } from "../../src/tenant";

export const ORG_A = "orgAshared01";
export const ORG_B = "orgBdedicated";
export const USER_A = "userAowner01";
export const USER_B = "userBadmin01";
export const SHARED_URL = "postgres://shared.invalid/stockroom";
export const DEDICATED_URL = "postgres://dedicated.invalid/stockroom";

// pgvector has to be loaded before the migration creates the vector columns.
export function createSalesDb(): PGlite {
  return new PGlite({ extensions: { vector } });
}

export async function migrateSales(db: PGlite): Promise<void> {
  const dir = path.join(process.cwd(), "db", "migrations");
  const files = fs.readdirSync(dir).filter((name) => name.endsWith(".sql")).sort();
  for (const file of files) {
    let sql = fs.readFileSync(path.join(dir, file), "utf8");
    // PGlite has no separate database to GRANT CONNECT on. Neon still runs this block.
    if (file.startsWith("0005")) {
      // PGlite does not apply CREATE ROLE inside the migration's DO block, and it has
      // no separate database for GRANT CONNECT. Neon still runs that file unchanged.
      await db.exec("create role stockroom_app login nosuperuser nocreatedb nocreaterole nobypassrls");
      sql = sql.replace(/do \$\$[\s\S]*?\$\$;/g, "");
    }
    await db.exec(sql);
  }
}

export function openMapped(databases: Map<string, PGlite>): Connector {
  return async (connectionString: string): Promise<SqlSession> => {
    const db = databases.get(connectionString);
    if (!db) throw new Error("Missing database");
    // Production connects as stockroom_app. The default PGlite user is a superuser,
    // and a superuser bypasses row-level security even when it is forced.
    await db.exec("set role stockroom_app");
    return {
      async query(text, params) {
        const result = await db.query(text, params as unknown[] | undefined);
        return { rows: result.rows as Record<string, unknown>[] };
      },
      async release() {
        await db.exec("reset role");
      },
    };
  };
}

export async function insertCustomer(db: PGlite, orgId: string, name: string, email: string): Promise<number> {
  const result = await db.query(
    "insert into sales.customers (org_id, name, email, city) values ($1, $2, $3, 'Karachi') returning customer_id",
    [orgId, name, email],
  );
  const row = result.rows[0] as { customer_id: unknown };
  return Number(row.customer_id);
}

export async function insertOrder(db: PGlite, orgId: string, orderId: number, customerId: number): Promise<void> {
  await db.query(
    "insert into sales.orders (org_id, order_id, customer_id, order_date) values ($1, $2, $3, '2026-12-01')",
    [orgId, orderId, customerId],
  );
}

export function requestFor(orgId: string, userId: string, role: RequestTenant["role"], tier: RequestTenant["tier"], connectionString: string): RequestTenant {
  return {
    orgId,
    userId,
    role,
    tier,
    connectionString,
    binding: tier === "dedicated" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE",
    requestId: "request0001",
  };
}

export function memoryKv(): KvLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    async get(key) {
      return store.has(key) ? store.get(key)! : null;
    },
    async put(key, value) {
      store.set(key, value);
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

const AUTH_SQL = `
create table "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" text not null, "updatedAt" text not null);
create table "session" ("id" text not null primary key, "expiresAt" text not null, "token" text not null unique, "createdAt" text not null, "updatedAt" text not null, "ipAddress" text, "userAgent" text, "userId" text not null, "activeOrganizationId" text);
create table "organization" ("id" text not null primary key, "name" text not null, "slug" text not null unique, "logo" text, "createdAt" text not null, "metadata" text);
create table "member" ("id" text not null primary key, "organizationId" text not null, "userId" text not null, "role" text not null, "createdAt" text not null);
create table "invitation" ("id" text not null primary key, "organizationId" text not null, "email" text not null, "role" text, "status" text not null, "expiresAt" text not null, "createdAt" text not null, "inviterId" text not null);
`;

export function authDb(): { raw: DatabaseSync; d1: D1Like } {
  const raw = new DatabaseSync(":memory:");
  raw.exec(AUTH_SQL);
  const d1: D1Like = {
    prepare(query: string) {
      return {
        bind(...values: unknown[]) {
          return {
            async first<T>() {
              const row = raw.prepare(query).get(...(values as never[])) as T | undefined;
              return row ?? null;
            },
            async all<T>() {
              const results = raw.prepare(query).all(...(values as never[])) as T[];
              return { results };
            },
            async run() {
              raw.prepare(query).run(...(values as never[]));
              return {};
            },
          };
        },
      };
    },
  };
  return { raw, d1 };
}

export function seedAuth(raw: DatabaseSync): void {
  const now = "2026-12-10T00:00:00.000Z";
  const insertUser = raw.prepare(
    `insert into "user" (id, name, email, emailVerified, createdAt, updatedAt) values (?, ?, ?, 1, ?, ?)`,
  );
  insertUser.run(USER_A, "Ayesha", "ayesha@a.example", now, now);
  insertUser.run(USER_B, "Bilal", "bilal@b.example", now, now);
  raw.prepare(`insert into organization (id, name, slug, createdAt) values (?, ?, ?, ?)`).run(ORG_A, "Shared Traders", "shared-traders", now);
  raw.prepare(`insert into organization (id, name, slug, createdAt) values (?, ?, ?, ?)`).run(ORG_B, "Dedicated Traders", "dedicated-traders", now);
  raw.prepare(`insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)`).run("memberA", ORG_A, USER_A, "owner", now);
  raw.prepare(`insert into member (id, organizationId, userId, role, createdAt) values (?, ?, ?, ?, ?)`).run("memberB", ORG_B, USER_B, "admin", now);
  raw.prepare(
    `insert into session (id, expiresAt, token, createdAt, updatedAt, userId, activeOrganizationId) values (?, ?, ?, ?, ?, ?, ?)`,
  ).run("sessionA", "2099-01-01T00:00:00.000Z", "tokenA", now, now, USER_A, ORG_A);
  raw.prepare(
    `insert into session (id, expiresAt, token, createdAt, updatedAt, userId, activeOrganizationId) values (?, ?, ?, ?, ?, ?, ?)`,
  ).run("sessionB", "2099-01-01T00:00:00.000Z", "tokenB", now, now, USER_B, ORG_B);
}
