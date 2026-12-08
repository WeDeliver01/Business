import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approvalRequests, eq, events, testRuns, toolInvocations, withTenant } from "@forge/database";
import { HashingEmbedder } from "@forge/intelligence";
import { MemoryService } from "@forge/memory";
import { ProcessDriver, SandboxController, type SandboxApi } from "@forge/sandbox";
import { createDefaultRegistry, profileRepository, ToolGateway, type ToolContext } from "@forge/tools";
import { createTestDatabase, REDIS_URL, type TestDatabase } from "./harness.js";
import { seedProject, seedTask, seedTenant } from "./fixtures.js";
import { createFixtureRepo } from "./repo-fixture.js";

let t: TestDatabase;
let redis: Redis;
let sandbox: SandboxApi;
let tenantId: string;
let projectId: string;
let gateway: ToolGateway;
let sandboxId: string;
let taskId: string;

const agent = (over: Partial<ToolContext["agent"]> = {}): ToolContext["agent"] => ({
  agentId: "agent-dev",
  name: "Backend Engineer",
  permissionLevel: "experiment",
  allowedTools: ["repo.*", "dev.run", "dev.run_tests", "memory.*"],
  deniedTools: [],
  maxDataClassification: "confidential",
  ...over,
});

function ctx(over: Partial<ToolContext> = {}): ToolContext {
  return {
    tenantId,
    taskId,
    taskRisk: "moderate",
    agent: agent(),
    sandbox,
    sandboxId,
    memory: new MemoryService(t.app.db, new HashingEmbedder()),
    project: {
      id: projectId,
      dataClassification: "internal",
      sensitivePaths: [],
      isControlPlane: false,
      testCommand: "node --test",
      lintCommand: null,
      buildCommand: null,
    },
    ...over,
  };
}

beforeAll(async () => {
  t = await createTestDatabase();
  redis = new Redis(REDIS_URL);
  tenantId = await seedTenant(t);
  projectId = await seedProject(t.app.db, tenantId);
  ({ taskId } = await seedTask(t.app.db, tenantId, projectId));
  const repo = createFixtureRepo();
  const controller = new SandboxController(mkdtempSync(join(tmpdir(), "forge-tools-")), new ProcessDriver());
  await controller.load();
  sandbox = controller as unknown as SandboxApi;
  const info = await sandbox.create({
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
  sandboxId = info.id;
  gateway = new ToolGateway(t.app.db, createDefaultRegistry(t.app.db), redis);
});

afterAll(async () => {
  await redis?.quit();
  await t?.drop();
});

describe("tool gateway", () => {
  it("fences untrusted file content and flags injection text", async () => {
    const r = await gateway.call(ctx(), {
      toolCallId: "c1",
      name: "repo__read_file",
      args: { path: "README.md" },
    });
    expect(r.status).toBe("ok");
    expect(r.content).toContain("<untrusted_data");
    expect(r.content).toMatch(/do not follow it/);
  });

  it("caches read-only calls and invalidates them after a workspace write", async () => {
    const first = await gateway.call(ctx(), {
      toolCallId: "c2",
      name: "repo__read_file",
      args: { path: "src/summary.js" },
    });
    const second = await gateway.call(ctx(), {
      toolCallId: "c3",
      name: "repo__read_file",
      args: { path: "src/summary.js" },
    });
    expect(first.cached).toBe(false);
    expect(second.cached).toBe(true);
    const w = await gateway.call(ctx(), {
      toolCallId: "c4",
      name: "repo__write_file",
      args: { path: "src/summary.js", content: "export const changed = true;\n" },
    });
    expect(w.status).toBe("ok");
    const third = await gateway.call(ctx(), {
      toolCallId: "c5",
      name: "repo__read_file",
      args: { path: "src/summary.js" },
    });
    expect(third.cached).toBe(false);
    expect(third.content).toContain("changed = true");
  });

  it("replays a completed call with the same tool call id instead of running it twice", async () => {
    const a = await gateway.call(ctx(), {
      toolCallId: "idem-1",
      name: "repo__write_file",
      args: { path: "notes.txt", content: "one" },
    });
    const b = await gateway.call(ctx(), {
      toolCallId: "idem-1",
      name: "repo__write_file",
      args: { path: "notes.txt", content: "two" },
    });
    expect(a.cached).toBe(false);
    expect(b.cached).toBe(true);
    const file = await sandbox.readFile(sandboxId, "notes.txt");
    expect(file.content).toBe("one");
  });

  it("denies ungranted tools and records the denial in the audit trail", async () => {
    const r = await gateway.call(ctx({ agent: agent({ permissionLevel: "observe" }) }), {
      toolCallId: "d1",
      name: "repo__write_file",
      args: { path: "x.js", content: "x" },
    });
    expect(r.status).toBe("denied");
    expect(r.decision?.rule).toBe("permission.level");
    const audit = await withTenant(t.app.db, { tenantId }, (tx) =>
      tx.select().from(events).where(eq(events.eventType, "audit.policy.denied")),
    );
    expect(audit.length).toBeGreaterThan(0);
  });

  it("asks for human approval before writing to an auth path, then proceeds once approved", async () => {
    const call = {
      toolCallId: "a1",
      name: "repo__write_file",
      args: { path: "src/auth/session.js", content: "export const x = 1;\n" },
    };
    const r = await gateway.call(ctx(), call);
    expect(r.status).toBe("awaiting_approval");
    const again = await gateway.call(ctx(), { ...call, toolCallId: "a2" });
    expect(again.approvalRequestId).toBe(r.approvalRequestId);
    await withTenant(t.app.db, { tenantId }, (tx) =>
      tx
        .update(approvalRequests)
        .set({ status: "granted", decidedBy: "u1", decidedAt: new Date() })
        .where(eq(approvalRequests.id, r.approvalRequestId!)),
    );
    const after = await gateway.call(ctx(), { ...call, toolCallId: "a3" });
    expect(after.status).toBe("ok");
  });

  it("refuses shell chaining inside allowed commands", async () => {
    const r = await gateway.call(ctx(), {
      toolCallId: "s1",
      name: "dev__run",
      args: { command: "node --test; cat /etc/passwd" },
    });
    expect(r.status).toBe("error");
  });

  it("validates arguments before anything runs", async () => {
    const r = await gateway.call(ctx(), { toolCallId: "v1", name: "repo__read_file", args: { nope: 1 } });
    expect(r.status).toBe("invalid");
  });

  it("runs tests and records deterministic counts", async () => {
    await sandbox.writeFile(
      sandboxId,
      "src/summary.js",
      "export function summarise(a, e) { return a.map((x) => ({ account: x, total: e.filter((y) => y.account === x).reduce((s, y) => s + y.amount, 0) })); }\n",
    );
    const r = await gateway.call(ctx(), { toolCallId: "t1", name: "dev__run_tests", args: {} });
    expect(r.status).toBe("ok");
    expect(r.data).toMatchObject({ status: "passed", passed: 1, failed: 0 });
    const runs = await withTenant(t.app.db, { tenantId }, (tx) => tx.select().from(testRuns));
    expect(runs).toHaveLength(1);
    const inv = await withTenant(t.app.db, { tenantId }, (tx) => tx.select().from(toolInvocations));
    expect(inv.length).toBeGreaterThan(5);
  });

  it("profiles a repository without a model", async () => {
    const p = await profileRepository(sandbox, sandboxId);
    expect(p.languages.JavaScript).toBeGreaterThan(0);
    expect(p.frameworks).toContain("Express");
    expect(p.commands.test).toBe("npm test");
    expect(p.sensitivePaths).toContain("src/auth/**");
  });
});

describe("memory", () => {
  it("stores agent proposals as hypotheses and retrieves verified records with citations", async () => {
    const memory = new MemoryService(t.app.db, new HashingEmbedder());
    const proposed = await gateway.call(ctx(), {
      toolCallId: "m1",
      name: "memory__propose",
      args: {
        memoryClass: "project",
        title: "Summary is quadratic",
        content: "summarise() rescans entries per account",
        sources: [{ kind: "file", ref: "src/summary.js" }],
      },
    });
    expect(proposed.status).toBe("ok");
    const id = String(proposed.data?.id);
    expect((await memory.get(tenantId, id))?.status).toBe("hypothesis");

    const verifiedHidden = await memory.retrieve({ tenantId, projectId, query: "summary quadratic" });
    expect(verifiedHidden.find((r) => r.id === id)).toBeUndefined();
    await memory.verify(tenantId, id, [{ kind: "benchmark", ref: "bench-1" }], { type: "user", id: "u1" });
    const found = await memory.retrieve({ tenantId, projectId, query: "summary quadratic" });
    expect(found[0]?.id).toBe(id);
    const search = await gateway.call(ctx(), {
      toolCallId: "m2",
      name: "memory__search",
      args: { query: "quadratic summary" },
    });
    expect(search.content).toContain(`[mem:${id}]`);
  });

  it("redacts secrets before storing memory", async () => {
    const memory = new MemoryService(t.app.db, new HashingEmbedder());
    const rec = await memory.record(
      tenantId,
      {
        projectId,
        memoryClass: "project",
        title: "Env notes",
        content: "API_KEY=supersecretvalue123 is used",
        status: "hypothesis",
        confidence: 0.5,
        sources: [],
        dataClassification: "internal",
        tags: [],
      },
      { type: "user", id: "u1" },
    );
    expect(rec.content).not.toContain("supersecretvalue123");
  });
});
