import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import pg from "pg";
import * as schema from "./schema.js";

export type Schema = typeof schema;
export type Database = NodePgDatabase<Schema>;
/** A transaction scoped to one tenant. Row-level security filters every statement inside it. */
export type TenantTx = Parameters<Parameters<Database["transaction"]>[0]>[0];

export interface DbHandle {
  db: Database;
  pool: pg.Pool;
  close(): Promise<void>;
}

// numeric columns come back as strings by default; FORGE stores money with six decimals.
pg.types.setTypeParser(pg.types.builtins.NUMERIC, (v) => (v === null ? null : Number(v)));
pg.types.setTypeParser(pg.types.builtins.INT8, (v) => (v === null ? null : Number(v)));

export function createDb(
  connectionString: string,
  opts: { max?: number; applicationName?: string } = {},
): DbHandle {
  const pool = new pg.Pool({
    connectionString,
    max: opts.max ?? 10,
    application_name: opts.applicationName ?? "forge",
  });
  const db = drizzle({ client: pool, schema, casing: "snake_case" });
  return { db, pool, close: () => pool.end() };
}

export interface TenantScope {
  tenantId: string;
  userId?: string;
}

/** Runs fn in a transaction where forge.tenant_id is set, so RLS limits it to that tenant's rows. */
export async function withTenant<T>(
  db: Database,
  scope: TenantScope,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  if (!scope.tenantId) throw new Error("withTenant requires a tenant id");
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('forge.tenant_id', ${scope.tenantId}, true)`);
    if (scope.userId) await tx.execute(sql`select set_config('forge.user_id', ${scope.userId}, true)`);
    return fn(tx);
  });
}

/** For background jobs that must enumerate tenants. Only the tenants table honours this flag. */
export async function listTenantIds(db: Database): Promise<string[]> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('forge.system', 'on', true)`);
    const rows = await tx.select({ id: schema.tenants.id }).from(schema.tenants);
    return rows.map((r) => r.id);
  });
}
