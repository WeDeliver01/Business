import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentDefinition, TaskEnvelope } from "@forge/contracts";
import { agentRuns, eq, events, withTenant } from "@forge/database";
import { GatewayStore, HashingEmbedder, IntelligenceGateway, ScriptedAdapter } from "@forge/intelligence";
import { MemoryService } from "@forge/memory";
import { ProcessDriver, SandboxController, type SandboxApi } from "@forge/sandbox";
import { createDefaultRegistry, ToolGateway, type ToolContext } from "@forge/tools";
import {
  AgentRuntime,
  createDemoScript,
  loadAgent,
  saveAgentVersion,
  seedWorkforce,
} from "@forge/agent-runtime";
import { PolicyViolation } from "@forge/policy";
import { createTestDatabase, REDIS_URL, type TestDatabase } from "./harness.js";
import { seedProject, seedTask, seedTenant } from "./fixtures.js";
import { createFixtureRepo } from "./repo-fixture.js";

let t: TestDatabase;
let redis: Redis;
let tenantId: string;
let projectId: string;
let sandbox: SandboxApi;
let workforce: Map<string, AgentDefinition>;
let scripted: ScriptedAdapter;
let runtime: AgentRuntime;
let repo: { path: string; sha: string };

function grant(a: AgentDefinition): ToolContext["agent"] {
  return {
    agentId: a.id,
    name: a.name,
    permissionLevel: a.permissionLevel,
    allowedTools: a.allowedTools,
    deniedTools: a.deniedTools,
    maxDataClassification: a.maxDataClassification,
  };
}

async function setup(agent: AgentDefinition, taskId: string, sandboxId: string, workflowId: string) {
  const envelope: TaskEnvelope = {
    tenantId,
    projectId,
    workflowId,
    taskId,
    title: "Speed up the financial summary",
    objective:
      "The financial summary endpoint is slow for large ledgers. Make summarise() linear without changing its output.",
    acceptanceCriteria: ["Output is unchanged for existing tests", "Runs in linear time"],
    riskLevel: "moderate",
    inputs: [],
    workspaceId: sandboxId,
    repositoryRef: { fullName: "local/fixture", commitSha: repo.sha, branch: `forge/${taskId}` },
    budget: { maxUsd: 5, maxInputTokens: 1_000_000, maxOutputTokens: 100_000 },
  };
  const toolContext: ToolContext = {
    tenantId,
    taskId,
    workflowId,
    taskRisk: "moderate",
    agent: grant(agent),
    sandbox,
    sandboxId,
    project: {
      id: projectId,
      dataClassification: "internal",
      sensitivePaths: [],
      isControlPlane: false,
      testCommand: "node --test",
      lintCommand: null,
      buildCommand: null,
    },
  };
  return { envelope, toolContext };
}

beforeAll(async () => {
  t = await createTestDatabase();
  redis = new Redis(REDIS_URL, { db: 4 });
  await redis.flushdb();
  tenantId = await seedTenant(t);
  projectId = await seedProject(t.app.db, tenantId);
  workforce = new Map((await seedWorkforce(t.app.db, tenantId)).map((a) => [a.slug, a]));
  repo = createFixtureRepo();
  const controller = new SandboxController(mkdtempSync(join(tmpdir(), "forge-agent-")), new ProcessDriver());
  await controller.load();
  sandbox = controller as unknown as SandboxApi;
  scripted = new ScriptedAdapter(createDemoScript());
  const intelligence = new IntelligenceGateway({
    adapters: [scripted],
    store: new GatewayStore(t.app.db, 0),
    redis,
    embedder: new HashingEmbedder(),
    providerClearance: { scripted: "confidential" },
    retrySleep: async () => undefined,
  });
  const registry = createDefaultRegistry(t.app.db);
  runtime = new AgentRuntime(
    t.app.db,
    intelligence,
    new ToolGateway(t.app.db, registry, redis),
    registry,
    new MemoryService(t.app.db, new HashingEmbedder()),
  );
});

afterAll(async () => {
  await redis?.quit();
  await t?.drop();
});

describe("agent runtime", () => {
  it("installs a versioned workforce", () => {
    expect(workforce.size).toBeGreaterThanOrEqual(10);
    expect(workforce.get("code-reviewer")?.permissionLevel).toBe("experiment");
  });

  it("plans, implements and independently reviews a change on the scripted provider", async () => {
    const { taskId, workflowId } = await seedTask(t.app.db, tenantId, projectId, 5, 20);
    const sbx = await sandbox.create({
      tenantId,
      projectId,
      taskId,
      repository: { url: repo.path, commitSha: repo.sha, ref: "HEAD" },
      branch: `forge/${taskId}`,
      image: "forge-sandbox:latest",
      network: "none",
      allowedCommands: ["node --test"],
      limits: {
        cpus: 1,
        memoryMb: 512,
        pids: 128,
        diskMb: 512,
        commandTimeoutMs: 60_000,
        maxOutputBytes: 200_000,
      },
    });

    const director = workforce.get("project-director")!;
    const plan = await runtime.run({
      agent: director,
      ...(await setup(director, taskId, sbx.id, workflowId!)),
    });
    expect(plan.result.outcome).toBe("completed");
    expect(plan.result.plan.map((p) => p.role)).toEqual(["backend-engineer", "qa-engineer"]);

    const engineer = workforce.get("backend-engineer")!;
    const impl = await runtime.run({
      agent: engineer,
      ...(await setup(engineer, taskId, sbx.id, workflowId!)),
    });
    expect(impl.result.outcome).toBe("completed");
    expect(impl.result.summary).toMatch(/single pass/);
    expect(impl.models).toEqual(["scripted/scripted-medium"]);
    const changed = await sandbox.readFile(sbx.id, "src/summary.js");
    expect(changed.content).toContain("new Map()");

    const reviewer = workforce.get("code-reviewer")!;
    const review = await runtime.run({
      agent: reviewer,
      ...(await setup(reviewer, taskId, sbx.id, workflowId!)),
    });
    expect(review.result.verdict).toBe("approve");

    const runs = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.select().from(agentRuns).where(eq(agentRuns.taskId, taskId)),
    );
    expect(runs).toHaveLength(3);
    expect(runs.every((r) => r.status === "completed")).toBe(true);
  });

  it("rejects invalid results and escalates to a stronger tier", async () => {
    const { taskId, workflowId } = await seedTask(t.app.db, tenantId, projectId, 5, 20);
    let n = 0;
    scripted.setScript((req, model) => {
      n++;
      if (n <= 2) return { toolCalls: [{ name: "submit_result", arguments: { outcome: "completed" } }] };
      return {
        toolCalls: [
          {
            name: "submit_result",
            arguments: {
              outcome: "completed",
              summary: `fixed on ${model}`,
              confidence: 0.7,
              verdict: req.metadata?.role === "code-reviewer" ? "approve" : undefined,
            },
          },
        ],
      };
    });
    const engineer = workforce.get("backend-engineer")!;
    const out = await runtime.run({
      agent: engineer,
      ...(await setup(engineer, taskId, "none", workflowId!)),
    });
    expect(out.result.summary).toBe("fixed on scripted-large");
    expect(out.escalationLevel).toBe(1);
    const rejected = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.select().from(events).where(eq(events.eventType, "agent.output.rejected")),
    );
    expect(rejected.length).toBeGreaterThanOrEqual(2);
    scripted.setScript(createDemoScript());
  });

  it("stops at the step limit with a blocked result", async () => {
    const { taskId, workflowId } = await seedTask(t.app.db, tenantId, projectId, 5, 20);
    scripted.setScript(() => ({ text: "thinking out loud" }));
    const a = { ...workforce.get("qa-engineer")!, maxSteps: 3 };
    const out = await runtime.run({ agent: a, ...(await setup(a, taskId, "none", workflowId!)) });
    expect(out.result.outcome).toBe("blocked");
    expect(out.steps).toBe(3);
    scripted.setScript(createDemoScript());
  });

  it("refuses permission changes made by an agent and versions changes made by an owner", async () => {
    const qa = workforce.get("qa-engineer")!;
    await expect(
      withTenant(t.app.db, { tenantId }, (tx) =>
        saveAgentVersion(tx, tenantId, { ...qa, permissionLevel: "execute" }, { type: "agent", id: qa.id }),
      ),
    ).rejects.toBeInstanceOf(PolicyViolation);
    const v2 = await withTenant(t.app.db, { tenantId }, (tx) =>
      saveAgentVersion(tx, tenantId, { ...qa, maxSteps: 25 }, { type: "user", id: "u1", role: "admin" }),
    );
    expect(v2.version).toBe(2);
    const v1 = await withTenant(t.app.db, { tenantId }, (tx) => loadAgent(tx, qa.slug, 1));
    expect(v1?.maxSteps).toBe(20);
  });
});
