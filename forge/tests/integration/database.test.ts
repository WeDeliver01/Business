import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, events, migrate, projects, recordEvent, sql, tenants, withTenant } from "@forge/database";
import { createTestDatabase, expectDbError, type TestDatabase } from "./harness.js";

let t: TestDatabase;

beforeAll(async () => {
  t = await createTestDatabase();
  await t.owner.db.insert(tenants).values([
    { id: "t_a", slug: "a", name: "A" },
    { id: "t_b", slug: "b", name: "B" },
  ]);
});
afterAll(async () => t?.drop());

describe("database security model", () => {
  it("re-running migrations applies nothing", async () => {
    const r = await migrate(t.ownerUrl);
    expect(r.applied).toEqual([]);
  });

  it("isolates tenants with row-level security", async () => {
    await withTenant(t.app.db, { tenantId: "t_a" }, (tx) =>
      tx.insert(projects).values({ id: "p_a", tenantId: "t_a", slug: "alpha", name: "Alpha" }),
    );
    await withTenant(t.app.db, { tenantId: "t_b" }, (tx) =>
      tx.insert(projects).values({ id: "p_b", tenantId: "t_b", slug: "beta", name: "Beta" }),
    );
    const seenByA = await withTenant(t.app.db, { tenantId: "t_a" }, (tx) => tx.select().from(projects));
    expect(seenByA.map((p) => p.id)).toEqual(["p_a"]);
    const lookup = await withTenant(t.app.db, { tenantId: "t_a" }, (tx) =>
      tx.select().from(projects).where(eq(projects.id, "p_b")),
    );
    expect(lookup).toEqual([]);
  });

  it("refuses writes into another tenant", async () => {
    await expect(
      withTenant(t.app.db, { tenantId: "t_a" }, (tx) =>
        tx.insert(projects).values({ id: "p_x", tenantId: "t_b", slug: "x", name: "X" }),
      ),
    ).rejects.toThrow();
  });

  it("shows nothing without a tenant", async () => {
    const rows = await t.app.db.select().from(projects);
    expect(rows).toEqual([]);
  });

  it("keeps the event history append-only, even for the owner", async () => {
    const e = await withTenant(t.app.db, { tenantId: "t_a" }, (tx) =>
      recordEvent(tx, "t_a", {
        eventType: "project.created",
        actor: { type: "system", id: "test" },
        projectId: "p_a",
      }),
    );
    await expectDbError(
      withTenant(t.app.db, { tenantId: "t_a" }, (tx) => tx.delete(events).where(eq(events.id, e.eventId))),
      /permission denied/,
    );
    await expectDbError(t.owner.db.execute(sql`update events set event_type = 'x'`), /append-only/);
  });

  it("does not let the runtime role create tenants", async () => {
    await expect(t.app.db.insert(tenants).values({ id: "t_c", slug: "c", name: "C" })).rejects.toThrow();
  });
});
