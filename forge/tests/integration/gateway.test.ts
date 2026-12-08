import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Redis } from "ioredis";
import { newId, type NormalizedModelRequest } from "@forge/contracts";
import { and, costLedger, eq, events, modelRequests, sql, withTenant } from "@forge/database";
import {
  BudgetExceededError,
  GatewayStore,
  HashingEmbedder,
  IntelligenceGateway,
  ModelError,
  ScriptedAdapter,
  seedRoutingPolicies,
} from "@forge/intelligence";
import { createTestDatabase, REDIS_URL, type TestDatabase } from "./harness.js";
import { seedProject, seedTask, seedTenant } from "./fixtures.js";

let t: TestDatabase;
let redis: Redis;
let tenantId: string;
let projectId: string;
let otherProjectId: string;
let scripted: ScriptedAdapter;
let backup: ScriptedAdapter;
let gateway: IntelligenceGateway;
let store: GatewayStore;

function req(over: Partial<NormalizedModelRequest> = {}): NormalizedModelRequest {
  return {
    requestId: newId(),
    tenantId,
    projectId,
    purpose: "explain module",
    workloadClass: "standard_coding",
    systemInstructions: "You explain code precisely.",
    messages: [{ role: "user", content: "Explain the ledger module" }],
    maxOutputTokens: 500,
    dataClassification: "internal",
    ...over,
  };
}

beforeAll(async () => {
  t = await createTestDatabase();
  redis = new Redis(REDIS_URL, { db: 3 });
  tenantId = await seedTenant(t);
  projectId = await seedProject(t.app.db, tenantId, { monthlyBudgetUsd: 50 });
  otherProjectId = await seedProject(t.app.db, tenantId);
});
afterAll(async () => {
  await redis?.quit();
  await t?.drop();
});
beforeEach(async () => {
  await redis.flushdb();
  scripted = new ScriptedAdapter(() => ({ text: "The ledger posts balanced journals." }));
  backup = new ScriptedAdapter(() => ({ text: "backup answer" }), { provider: "backup" });
  store = new GatewayStore(t.app.db, 0);
  gateway = new IntelligenceGateway({
    adapters: [scripted, backup],
    store,
    redis,
    embedder: new HashingEmbedder(),
    providerClearance: { scripted: "confidential", backup: "internal" },
    retrySleep: async () => undefined,
    circuit: { failureThreshold: 2, openMs: 60_000 },
  });
});

describe("intelligence gateway", () => {
  it("records usage, cost and an event for every call", async () => {
    const r = await gateway.generate(req());
    expect(r).toMatchObject({ provider: "scripted", model: "scripted-medium", cache: { hit: false } });
    expect(r.costUsd).toBeGreaterThan(0);
    const [row] = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.select().from(modelRequests).where(eq(modelRequests.id, r.requestId)),
    );
    expect(row).toMatchObject({
      provider: "scripted",
      status: "completed",
      cacheHit: false,
      pricingVersion: "2026-11-claude-api",
    });
    const ledger = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.select().from(costLedger).where(eq(costLedger.modelRequestId, r.requestId)),
    );
    expect(ledger[0]?.amountUsd).toBeCloseTo(r.costUsd!);
    const ev = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx
        .select()
        .from(events)
        .where(
          and(
            eq(events.eventType, "model.request.completed"),
            sql`${events.data}->>'requestId' = ${r.requestId}`,
          ),
        ),
    );
    expect(ev).toHaveLength(1);
  });

  it("serves an identical request from the exact cache without calling the provider", async () => {
    await gateway.generate(req());
    const second = await gateway.generate(req());
    expect(second.cache).toMatchObject({ hit: true, type: "exact" });
    expect(second.costUsd).toBe(0);
    expect(scripted.calls).toHaveLength(1);
    const [row] = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.select().from(modelRequests).where(eq(modelRequests.id, second.requestId)),
    );
    expect(row?.savedUsd).toBeGreaterThan(0);
  });

  it("never shares cache entries across projects", async () => {
    await gateway.generate(req());
    const other = await gateway.generate(req({ projectId: otherProjectId }));
    expect(other.cache.hit).toBe(false);
    expect(scripted.calls).toHaveLength(2);
  });

  it("bypasses the cache for unsafe purposes", async () => {
    await gateway.generate(req({ purpose: "security review" }));
    const again = await gateway.generate(req({ purpose: "security review" }));
    expect(again.cache.hit).toBe(false);
  });

  it("coalesces identical concurrent calls into one provider call", async () => {
    scripted.setScript(async () => {
      await new Promise((r) => setTimeout(r, 150));
      return { text: "slow answer" };
    });
    const results = await Promise.all([
      gateway.generate(req()),
      gateway.generate(req()),
      gateway.generate(req()),
    ]);
    expect(scripted.calls).toHaveLength(1);
    expect(results.map((r) => r.text)).toEqual(["slow answer", "slow answer", "slow answer"]);
  });

  it("reuses a validated semantic answer for a paraphrased explanation", async () => {
    const policy = { semantic: true, semanticThreshold: 0.6 };
    const first = await gateway.generate(
      req({
        cachePolicy: policy,
        messages: [{ role: "user", content: "how does the user authentication flow work in this service" }],
      }),
    );
    // Not served until validated downstream.
    const before = await gateway.generate(
      req({
        cachePolicy: policy,
        messages: [{ role: "user", content: "how does user authentication flow work in the service" }],
      }),
    );
    expect(before.cache.hit).toBe(false);
    await gateway.reportValidation(tenantId, first.requestId, true);
    const after = await gateway.generate(
      req({
        cachePolicy: policy,
        messages: [
          { role: "user", content: "how does the authentication flow for users work in this service" },
        ],
      }),
    );
    expect(after.cache).toMatchObject({ hit: true, type: "semantic" });
    expect(after.cache.similarity).toBeGreaterThan(0.6);
  });

  it("stops at the task budget and records the refusal", async () => {
    const { taskId } = await seedTask(t.app.db, tenantId, projectId, 0.004);
    await expect(gateway.generate(req({ taskId, maxOutputTokens: 1000 }))).rejects.toBeInstanceOf(
      BudgetExceededError,
    );
    expect(scripted.calls).toHaveLength(0);
    const ev = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx
        .select()
        .from(events)
        .where(and(eq(events.eventType, "model.budget.exceeded"), eq(events.taskId, taskId))),
    );
    expect(ev).toHaveLength(1);
  });

  it("does not let parallel fan-out overspend a workflow budget", async () => {
    const { taskId, workflowId } = await seedTask(t.app.db, tenantId, projectId, 100, 0.03);
    scripted.setScript(async () => {
      await new Promise((r) => setTimeout(r, 50));
      return { text: "x" };
    });
    const calls = Array.from({ length: 6 }, (_, i) =>
      gateway
        .generate(
          req({
            taskId,
            workflowId: workflowId!,
            maxOutputTokens: 1000,
            messages: [{ role: "user", content: `question ${i}` }],
          }),
        )
        .then(
          () => "ok",
          (e: unknown) => (e instanceof BudgetExceededError ? "denied" : "error"),
        ),
    );
    const outcomes = await Promise.all(calls);
    // Each call reserves about $0.01 (1000 output tokens at $10/M): at most three fit in $0.03.
    expect(outcomes.filter((o) => o === "ok").length).toBeLessThanOrEqual(3);
    expect(outcomes.filter((o) => o === "denied").length).toBeGreaterThanOrEqual(3);
    const [spent] = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx
        .select({ v: sql<number>`coalesce(sum(amount_usd),0)` })
        .from(costLedger)
        .where(eq(costLedger.workflowId, workflowId!)),
    );
    expect(Number(spent?.v)).toBeLessThanOrEqual(0.03);
  });

  it("rejects output that fails validation and records it", async () => {
    await expect(
      gateway.generate(req({ purpose: "classify", workloadClass: "routine" }), {
        validate: () => "missing field verdict",
      }),
    ).rejects.toMatchObject({ code: "invalid_output" });
  });

  it("refuses to send data above the provider's clearance", async () => {
    await expect(gateway.generate(req({ dataClassification: "restricted" }))).rejects.toMatchObject({
      code: "policy_denied",
    });
  });

  it("retries transient errors, opens the circuit, then uses an allowed fallback", async () => {
    await seedRoutingPolicies(t.app.db, tenantId, [
      {
        name: "with fallback",
        workloadClass: "complex_reasoning",
        tiers: [{ provider: "scripted", model: "scripted-large" }],
        fallbacks: [{ provider: "backup", model: "scripted-large" }],
      },
    ]);
    scripted.setScript(() => new ModelError("provider_unavailable", "overloaded", "scripted"));
    const r1 = req({
      workloadClass: "complex_reasoning",
      purpose: "plan",
      messages: [{ role: "user", content: "a" }],
    });
    await expect(gateway.generate(r1)).rejects.toMatchObject({
      code: expect.stringMatching(/provider_unavailable|circuit_open/),
    });
    expect(gateway.circuitStates().scripted).toBe("open");
    const r2 = await gateway.generate(
      req({
        workloadClass: "complex_reasoning",
        purpose: "plan",
        messages: [{ role: "user", content: "b" }],
      }),
    );
    expect(r2.provider).toBe("backup");
    const failed = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.select().from(modelRequests).where(eq(modelRequests.id, r1.requestId)),
    );
    expect(failed[0]).toMatchObject({ status: "failed" });
  });

  it("redacts secrets before they reach the provider", async () => {
    await gateway.generate(
      req({ messages: [{ role: "user", content: "config: API_KEY=sk-ant-api03-zzzzzzzzzzzzzzzzzzzzzzzz" }] }),
    );
    const sent = JSON.stringify(scripted.calls[0]!.request.messages);
    expect(sent).not.toContain("zzzzzzzz");
    expect(sent).toContain("[REDACTED");
  });
});
