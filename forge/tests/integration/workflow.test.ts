import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, Connection } from "@temporalio/client";
import type { Worker } from "@temporalio/worker";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId, type RiskTier } from "@forge/contracts";
import {
  and,
  approvalRequests,
  eq,
  events,
  memoryRecords,
  projects,
  pullRequests,
  tasks,
  withTenant,
  workflows,
} from "@forge/database";
import { GatewayStore, HashingEmbedder, IntelligenceGateway, ScriptedAdapter } from "@forge/intelligence";
import { KnowledgeGraph, MemoryService } from "@forge/memory";
import { ProcessDriver, SandboxController, type SandboxApi } from "@forge/sandbox";
import { createDefaultRegistry, ToolGateway } from "@forge/tools";
import { AgentRuntime, createDemoScript, seedWorkforce } from "@forge/agent-runtime";
import {
  approvalDecidedSignal,
  cancelSignal,
  statusQuery,
  type WorkflowStatusView,
} from "@forge/orchestration";
import { createForgeWorker, evaluateAlerts } from "@forge/worker";
import { createTestDatabase, REDIS_URL, type TestDatabase } from "./harness.js";
import { seedTenant } from "./fixtures.js";
import { createFixtureRepo } from "./repo-fixture.js";

const ADDRESS = process.env.TEMPORAL_ADDRESS ?? "localhost:7233";
const temporalUp = await Connection.connect({ address: ADDRESS, connectTimeout: 2000 })
  .then(async (c) => {
    await c.close();
    return true;
  })
  .catch(() => false);

let t: TestDatabase;
let redis: Redis;
let tenantId: string;
let projectId: string;
let worker: Worker;
let running: Promise<void>;
let client: Client;
let connection: Connection;
const taskQueue = `forge-test-${newId().toLowerCase()}`;

async function startEngineering(risk: RiskTier, title = "Speed up the financial summary") {
  const workflowId = newId();
  const rootTaskId = newId();
  await withTenant(t.app.db, { tenantId }, async (tx) => {
    await tx.insert(workflows).values({
      id: workflowId,
      tenantId,
      projectId,
      kind: "engineering",
      status: "created",
      rootTaskId,
      temporalWorkflowId: `engineering-${workflowId}`,
      budgetUsd: 10,
      createdBy: "u1",
    });
    await tx.insert(tasks).values({
      id: rootTaskId,
      tenantId,
      projectId,
      workflowId,
      title,
      objective:
        "summarise() rescans every entry for each account. Make it linear without changing its output.",
      kind: "engineering",
      acceptanceCriteria: ["Existing tests pass", "summarise() is linear in accounts plus entries"],
      riskLevel: risk,
      status: "queued",
      budget: { maxUsd: 5, maxInputTokens: 2_000_000, maxOutputTokens: 200_000 },
      createdBy: "u1",
    });
  });
  const handle = await client.workflow.start("engineeringWorkflow", {
    taskQueue,
    workflowId: `engineering-${workflowId}`,
    args: [
      { tenantId, projectId, workflowId, rootTaskId, requestedBy: { type: "user", id: "u1", name: "Owner" } },
    ],
  });
  return { handle, workflowId, rootTaskId };
}

async function waitForPhase(
  handle: { query: (q: typeof statusQuery) => Promise<WorkflowStatusView> },
  phase: string,
  timeoutMs = 60_000,
): Promise<WorkflowStatusView> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await handle.query(statusQuery);
    if (v.phase === phase && (!phase.startsWith("awaiting") || v.pendingApprovals.length)) return v;
    if (["completed", "failed", "rejected", "cancelled"].includes(v.phase) || Date.now() > until)
      throw new Error(`Expected phase ${phase}, got ${v.phase}: ${v.error ?? ""}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function decide(
  approvalId: string,
  decision: "granted" | "rejected",
  signal: (d: { approvalId: string; decision: "granted" | "rejected"; decidedBy: string }) => Promise<void>,
) {
  await withTenant(t.app.db, { tenantId }, (tx) =>
    tx
      .update(approvalRequests)
      .set({ status: decision, decidedBy: "u1", decidedAt: new Date() })
      .where(eq(approvalRequests.id, approvalId)),
  );
  await signal({ approvalId, decision, decidedBy: "u1" });
}

beforeAll(async () => {
  if (!temporalUp) return;
  t = await createTestDatabase();
  redis = new Redis(REDIS_URL, { db: 5 });
  await redis.flushdb();
  tenantId = await seedTenant(t);
  await seedWorkforce(t.app.db, tenantId);
  const repo = createFixtureRepo();
  projectId = newId();
  await withTenant(t.app.db, { tenantId }, (tx) =>
    tx.insert(projects).values({
      id: projectId,
      tenantId,
      slug: "fixture",
      name: "Fixture app",
      repositoryUrl: repo.path,
      dataClassification: "internal",
      testCommand: "node --test",
    }),
  );
  const controller = new SandboxController(mkdtempSync(join(tmpdir(), "forge-wf-")), new ProcessDriver());
  await controller.load();
  const sandbox = controller as unknown as SandboxApi;
  const embedder = new HashingEmbedder();
  const intelligence = new IntelligenceGateway({
    adapters: [new ScriptedAdapter(createDemoScript())],
    store: new GatewayStore(t.app.db, 0),
    redis,
    embedder,
    providerClearance: { scripted: "confidential" },
  });
  const registry = createDefaultRegistry(t.app.db);
  const memory = new MemoryService(t.app.db, embedder);
  const runtime = new AgentRuntime(
    t.app.db,
    intelligence,
    new ToolGateway(t.app.db, registry, redis),
    registry,
    memory,
  );
  ({ worker } = await createForgeWorker({
    deps: { db: t.app.db, sandbox, runtime, memory, github: null },
    address: ADDRESS,
    namespace: "default",
    taskQueue,
    workflowsPath: new URL("../../packages/orchestration/src/workflows/index.ts", import.meta.url).pathname,
  }));
  running = worker.run();
  connection = await Connection.connect({ address: ADDRESS });
  client = new Client({ connection, namespace: "default" });
}, 120_000);

afterAll(async () => {
  if (!temporalUp) return;
  worker?.shutdown();
  await running;
  await connection?.close();
  await redis?.quit();
  await t?.drop();
});

describe.skipIf(!temporalUp)("engineering workflow on Temporal", () => {
  it("plans, implements, reviews, verifies, waits for a human and delivers", async () => {
    const { handle, workflowId, rootTaskId } = await startEngineering("moderate");
    const waiting = await waitForPhase(handle, "awaiting_merge_approval");
    expect(waiting.tasks.map((x) => x.status)).toEqual(["completed", "completed"]);
    expect(waiting.verification).toMatchObject({ status: "passed" });
    const [approval] = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.select().from(approvalRequests).where(eq(approvalRequests.id, waiting.pendingApprovals[0]!)),
    );
    expect(approval?.action).toBe("pull_request.create");
    expect(approval?.detail.diff).toContain("new Map()");
    expect(
      (
        await withTenant(t.app.db, { tenantId }, (tx) =>
          tx.select().from(workflows).where(eq(workflows.id, workflowId)),
        )
      )[0]?.status,
    ).toBe("waiting_for_human");

    await decide(approval!.id, "granted", (d) => handle.signal(approvalDecidedSignal, d));
    const result = await handle.result();
    expect(result.phase).toBe("completed");
    expect(result.pullRequest).toMatchObject({ status: "local" });

    const [wf] = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.select().from(workflows).where(eq(workflows.id, workflowId)),
    );
    expect(wf?.status).toBe("completed");
    expect(wf?.spentUsd).toBeGreaterThan(0);
    const allTasks = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.select().from(tasks).where(eq(tasks.workflowId, workflowId)),
    );
    expect(allTasks.every((x) => x.status === "completed")).toBe(true);
    expect(allTasks.find((x) => x.id === rootTaskId)?.status).toBe("completed");
    const prs = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.select().from(pullRequests).where(eq(pullRequests.workflowId, workflowId)),
    );
    expect(prs).toHaveLength(1);
    const learned = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx
        .select()
        .from(memoryRecords)
        .where(and(eq(memoryRecords.projectId, projectId), eq(memoryRecords.memoryClass, "episodic"))),
    );
    expect(learned[0]?.status).toBe("verified");
    const types = new Set(
      (
        await withTenant(t.app.db, { tenantId }, (tx) =>
          tx.select({ e: events.eventType }).from(events).where(eq(events.workflowId, workflowId)),
        )
      ).map((r) => r.e),
    );
    for (const e of [
      "workflow.started",
      "task.created",
      "agent.started",
      "review.completed",
      "test.run.completed",
      "approval.requested",
      "pull_request.opened",
      "workflow.completed",
    ])
      expect(types).toContain(e);
    const [project] = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.select().from(projects).where(eq(projects.id, projectId)),
    );
    expect((project?.profile as { frameworks?: string[] }).frameworks).toContain("Express");
    const graph = await new KnowledgeGraph(t.app.db).neighbourhood(tenantId, projectId);
    const byKey = new Map(graph.nodes.map((n) => [`${n.nodeType}:${n.key}`, n.id]));
    expect(byKey.has("Package:express")).toBe(true);
    const summaryFile = byKey.get("File:src/summary.js");
    expect(summaryFile).toBeTruthy();
    expect(graph.edges.some((e) => e.from === summaryFile && e.type === "tested_by")).toBe(true);
    const impact = await new KnowledgeGraph(t.app.db).impact(tenantId, byKey.get("Package:express")!);
    expect(impact.some((n) => n.nodeType === "Repository")).toBe(true);
  }, 120_000);

  it("asks for plan approval on high-risk work and stops when it is rejected", async () => {
    const { handle, workflowId } = await startEngineering("high", "Harden session validation");
    const v = await waitForPhase(handle, "awaiting_plan_approval");
    await decide(v.pendingApprovals[0]!, "rejected", (d) => handle.signal(approvalDecidedSignal, d));
    const result = await handle.result();
    expect(result.phase).toBe("rejected");
    const [wf] = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.select().from(workflows).where(eq(workflows.id, workflowId)),
    );
    expect(wf?.status).toBe("rejected");
    const subtasks = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.select().from(tasks).where(eq(tasks.workflowId, workflowId)),
    );
    expect(subtasks.filter((x) => x.parentTaskId).every((x) => x.status === "cancelled")).toBe(true);
  }, 60_000);

  it("cancels cleanly while waiting for a human", async () => {
    const { handle, workflowId } = await startEngineering("high", "Another risky change");
    await waitForPhase(handle, "awaiting_plan_approval");
    await handle.signal(cancelSignal, { by: "u1", reason: "no longer needed" });
    const result = await handle.result();
    expect(result.phase).toBe("cancelled");
    const pending = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx
        .select()
        .from(approvalRequests)
        .where(and(eq(approvalRequests.workflowId, workflowId), eq(approvalRequests.status, "pending"))),
    );
    expect(pending).toHaveLength(0);
  }, 60_000);

  it("raises and resolves alerts", async () => {
    await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.update(projects).set({ monthlyBudgetUsd: 0.000001 }).where(eq(projects.id, projectId)),
    );
    const first = await evaluateAlerts(t.app.db, null);
    expect(first.raised).toBeGreaterThanOrEqual(1);
    expect((await evaluateAlerts(t.app.db, null)).raised).toBe(0);
    await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.update(projects).set({ monthlyBudgetUsd: 1000 }).where(eq(projects.id, projectId)),
    );
    expect((await evaluateAlerts(t.app.db, null)).resolved).toBeGreaterThanOrEqual(1);
  });
});
