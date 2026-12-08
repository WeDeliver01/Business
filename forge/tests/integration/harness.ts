import { randomBytes } from "node:crypto";
import pg from "pg";
import { configureAppRole, createDb, migrate, type DbHandle } from "@forge/database";

/** Owner connection for the test Postgres server. Each test file gets its own database. */
export const ADMIN_URL =
  process.env.TEST_DATABASE_URL ?? "postgres://postgres:forge-dev@localhost:5432/postgres";
export const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://localhost:6379";
/**
 * forge_app is a cluster-wide role, so the password set here also applies to any local stack on
 * the same server. Defaulting to the dev password keeps a running dev API working during tests.
 */
export const APP_PASSWORD = process.env.TEST_APP_DB_PASSWORD ?? "forge-app-dev";

export interface TestDatabase {
  name: string;
  ownerUrl: string;
  appUrl: string;
  /** Connected as forge_app: row-level security applies. */
  app: DbHandle;
  /** Connected as the owner: for fixtures only. */
  owner: DbHandle;
  drop(): Promise<void>;
}

function withDb(url: string, db: string, user?: { name: string; password: string }): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  if (user) {
    u.username = user.name;
    u.password = user.password;
  }
  return u.toString();
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const name = `forge_test_${randomBytes(5).toString("hex")}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const ownerUrl = withDb(ADMIN_URL, name);
  await migrate(ownerUrl);
  await configureAppRole(ownerUrl, APP_PASSWORD);
  const appUrl = withDb(ADMIN_URL, name, { name: "forge_app", password: APP_PASSWORD });
  const app = createDb(appUrl, { max: 8 });
  const owner = createDb(ownerUrl, { max: 2 });
  return {
    name,
    ownerUrl,
    appUrl,
    app,
    owner,
    async drop() {
      await app.close();
      await owner.close();
      const c = new pg.Client({ connectionString: ADMIN_URL });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    },
  };
}

/** Drizzle wraps driver errors; this checks the message chain. */
export async function expectDbError(p: Promise<unknown>, re: RegExp): Promise<void> {
  try {
    await p;
  } catch (err) {
    const messages: string[] = [];
    let e: unknown = err;
    while (e instanceof Error) {
      messages.push(e.message);
      e = (e as Error & { cause?: unknown }).cause;
    }
    if (!messages.some((m) => re.test(m)))
      throw new Error(`Expected ${re}, got: ${messages.join(" | ")}`, { cause: err });
    return;
  }
  throw new Error(`Expected a database error matching ${re}`);
}
