import { mkdtempSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Connection } from "@temporalio/client";
import type { Worker } from "@temporalio/worker";
import { Redis } from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { newId } from "@forge/contracts";
import { GatewayStore, HashingEmbedder, IntelligenceGateway, ScriptedAdapter } from "@forge/intelligence";
import { MemoryService } from "@forge/memory";
import { ProcessDriver, SandboxController, type SandboxApi } from "@forge/sandbox";
import { createDefaultRegistry, ToolGateway } from "@forge/tools";
import { AgentRuntime, createDemoScript } from "@forge/agent-runtime";
import { createForgeWorker } from "@forge/worker";
import {
  bootstrapTenant,
  createApiApp,
  CSRF_HEADER,
  EventBus,
  TemporalOrchestrator,
  type ApiContext,
} from "@forge/api";
import { createTestDatabase, REDIS_URL, type TestDatabase } from "./harness.js";

const ADDRESS = process.env.TEMPORAL_ADDRESS ?? "localhost:7233";
const temporalUp = await Connection.connect({ address: ADDRESS, connectTimeout: 2000 })
  .then(async (c) => {
    await c.close();
    return true;
  })
  .catch(() => false);

const OWNER = { email: "owner@forge.test", password: "correct-horse-battery" };
const taskQueue = `forge-api-test-${newId().toLowerCase()}`;

let t: TestDatabase;
let redis: Redis;
let app: INestApplication;
let worker: Worker;
let running: Promise<void>;
let orchestrator: TemporalOrchestrator;
let events: EventBus;
let projectId: string;
let ownerCookie: string;
let ownerToken: string;
type Agent = ReturnType<typeof request>;
let http: Agent;

function cookieFrom(res: request.Response): string {
  const raw = res.headers["set-cookie"] as unknown as string[] | undefined;
  const c = raw?.find((x) => x.startsWith("forge_session="));
  if (!c) throw new Error("no session cookie");
  return c.split(";")[0]!;
}

async function signIn(email: string, password: string, issueToken = false) {
  return http.post("/api/v1/auth/sign-in").send({ email, password, issueToken });
}

async function until<T>(fn: () => Promise<T | null | undefined | false>, timeoutMs = 90_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 300));
  }
}

describe.skipIf(!temporalUp)("control-plane API", () => {
  beforeAll(async () => {
    t = await createTestDatabase();
    redis = new Redis(REDIS_URL, { db: 6 });
    await redis.flushdb();
    const boot = await bootstrapTenant({
      ownerUrl: t.ownerUrl,
      appUrl: t.appUrl,
      skipMigrations: true,
      tenantSlug: "acme",
      tenantName: "Acme",
      ownerEmail: OWNER.email,
      ownerName: "Olu Owner",
      ownerPassword: OWNER.password,
      providerMode: "scripted",
      demoRepositoryDir: join(mkdtempSync(join(tmpdir(), "forge-demo-")), "ledger"),
    });
    projectId = boot.demoProjectId!;
    // Bootstrapping twice changes nothing.
    const again = await bootstrapTenant({
      ownerUrl: t.ownerUrl,
      appUrl: t.appUrl,
      skipMigrations: true,
      tenantSlug: "acme",
      tenantName: "Acme",
      ownerEmail: OWNER.email,
      ownerName: "x",
      ownerPassword: OWNER.password,
      providerMode: "scripted",
      demoRepositoryDir: undefined,
    });
    expect(again.tenantId).toBe(boot.tenantId);
    expect(again.createdOwner).toBe(false);

    const controller = new SandboxController(
      mkdtempSync(join(tmpdir(), "forge-api-sbx-")),
      new ProcessDriver(),
    );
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

    orchestrator = await TemporalOrchestrator.connect(ADDRESS, "default", taskQueue);
    events = new EventBus(t.appUrl);
    await events.start();
    const ctx: ApiContext = {
      db: t.app.db,
      databaseUrl: t.appUrl,
      redis,
      orchestrator,
      events,
      memory,
      intelligence,
      sandbox,
      providerMode: "scripted",
      sandboxMode: "in-process-unisolated",
      secureCookies: false,
      sessionHours: 1,
      allowLocalRepositories: true,
    };
    app = await createApiApp(ctx, { logger: false });
    await app.init();
    http = request(app.getHttpServer());
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    worker?.shutdown();
    await running?.catch(() => undefined);
    await orchestrator?.close();
    await events?.stop();
    redis?.disconnect();
    await t?.drop();
  });

  it("serves health publicly and refuses everything else without a session", async () => {
    expect((await http.get("/api/v1/healthz")).status).toBe(200);
    expect((await http.get("/api/v1/projects")).status).toBe(401);
    expect((await http.get("/api/v1/projects").set("Authorization", "Bearer not-a-token")).status).toBe(401);
  });

  it("signs in with a cookie, requires the CSRF header for cookie writes, and accepts bearer tokens", async () => {
    expect((await signIn(OWNER.email, "wrong-password-here")).status).toBe(401);
    const res = await signIn(OWNER.email, OWNER.password, true);
    expect(res.status).toBe(200);
    ownerCookie = cookieFrom(res);
    expect(res.headers["set-cookie"]![0]).toMatch(/HttpOnly/i);
    ownerToken = res.body.token as string;

    const me = await http.get("/api/v1/auth/me").set("Cookie", ownerCookie);
    expect(me.body.user.role).toBe("owner");
    expect(me.body.providerMode).toBe("scripted");

    const body = { slug: "billing", name: "Billing", repositoryUrl: "https://example.com/billing.git" };
    expect((await http.post("/api/v1/projects").set("Cookie", ownerCookie).send(body)).status).toBe(403);
    const created = await http
      .post("/api/v1/projects")
      .set("Cookie", ownerCookie)
      .set(CSRF_HEADER, "1")
      .send(body);
    expect(created.status).toBe(201);
    expect(
      (await http.post("/api/v1/projects").set("Authorization", `Bearer ${ownerToken}`).send(body)).status,
    ).toBe(409);
    expect(
      (
        await http
          .post("/api/v1/projects")
          .set("Authorization", `Bearer ${ownerToken}`)
          .send({ ...body, slug: "plain", repositoryUrl: "http://insecure/x.git" })
      ).status,
    ).toBe(400);

    const projects = await http.get("/api/v1/projects").set("Cookie", ownerCookie);
    expect(projects.body.map((p: { slug: string }) => p.slug).sort()).toEqual(["billing", "ledger-service"]);
  });

  it("hides projects from members who do not belong to them, and from other tenants", async () => {
    const invite = await http.post("/api/v1/members").set("Authorization", `Bearer ${ownerToken}`).send({
      email: "viewer@forge.test",
      name: "Vee Viewer",
      role: "viewer",
      password: "viewer-password-123",
    });
    expect(invite.status).toBe(201);
    const viewer = (await signIn("viewer@forge.test", "viewer-password-123", true)).body.token as string;
    const auth = { Authorization: `Bearer ${viewer}` };
    expect((await http.get("/api/v1/projects").set(auth)).body).toEqual([]);
    expect((await http.get(`/api/v1/projects/${projectId}`).set(auth)).status).toBe(404);
    expect((await http.get("/api/v1/members").set(auth)).status).toBe(403);
    expect((await http.get("/api/v1/memory").set(auth)).status).toBe(400);
    expect((await http.get(`/api/v1/memory?projectId=${projectId}`).set(auth)).status).toBe(404);
    expect((await http.get("/api/v1/review-findings").set(auth)).body).toEqual([]);
    expect((await http.post(`/api/v1/projects/${projectId}/tasks`).set(auth).send({})).status).toBe(403);

    await bootstrapTenant({
      ownerUrl: t.ownerUrl,
      appUrl: t.appUrl,
      skipMigrations: true,
      tenantSlug: "globex",
      tenantName: "Globex",
      ownerEmail: "boss@globex.test",
      ownerName: "Globex Boss",
      ownerPassword: "globex-password-1",
      providerMode: "scripted",
    });
    const other = (await signIn("boss@globex.test", "globex-password-1", true)).body.token as string;
    expect(
      (await http.get(`/api/v1/projects/${projectId}`).set("Authorization", `Bearer ${other}`)).status,
    ).toBe(404);
    expect((await http.get("/api/v1/projects").set("Authorization", `Bearer ${other}`)).body).toEqual([]);
    expect(
      (await http.get("/api/v1/agents").set("Authorization", `Bearer ${other}`)).body.length,
    ).toBeGreaterThan(5);
  });

  it("validates task input", async () => {
    const res = await http
      .post(`/api/v1/projects/${projectId}/tasks`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({ title: "x" });
    expect(res.status).toBe(400);
    expect(res.body.issues.length).toBeGreaterThan(0);
  });

  it("launches an engineering task, takes the approval through the API and delivers", async () => {
    const auth = { Authorization: `Bearer ${ownerToken}` };
    const body = {
      title: "Speed up the financial summary",
      objective:
        "summarise() rescans every entry for each account. Make it linear without changing its output.",
      acceptanceCriteria: ["Existing tests pass", "summarise() is linear in accounts plus entries"],
      riskLevel: "moderate",
      budget: { maxUsd: 5, maxInputTokens: 2_000_000, maxOutputTokens: 200_000 },
    };
    const first = await http
      .post(`/api/v1/projects/${projectId}/tasks`)
      .set(auth)
      .set("Idempotency-Key", "launch-1")
      .send(body);
    expect(first.status).toBe(201);
    const replay = await http
      .post(`/api/v1/projects/${projectId}/tasks`)
      .set(auth)
      .set("Idempotency-Key", "launch-1")
      .send(body);
    expect(replay.body).toEqual(first.body);
    expect(
      (
        await http
          .post(`/api/v1/projects/${projectId}/tasks`)
          .set(auth)
          .set("Idempotency-Key", "launch-1")
          .send({ ...body, title: "Different" })
      ).status,
    ).toBe(409);
    const { taskId, workflowId } = first.body as { taskId: string; workflowId: string };

    const approval = await until(async () => {
      const r = await http.get("/api/v1/approvals?status=pending").set(auth);
      return (r.body as { id: string; action: string; workflowId: string; canDecide: boolean }[]).find(
        (a) => a.workflowId === workflowId,
      );
    });
    expect(approval.action).toBe("pull_request.create");
    expect(approval.canDecide).toBe(true);
    expect(
      (await http.post(`/api/v1/approvals/${approval.id}/decision`).set(auth).send({ decision: "granted" }))
        .status,
    ).toBe(400);
    const decided = await http
      .post(`/api/v1/approvals/${approval.id}/decision`)
      .set(auth)
      .send({ decision: "granted", reason: "Diff and tests look right" });
    expect(decided.status).toBe(201);
    expect(decided.body.signalled).toBe(true);
    expect(
      (
        await http
          .post(`/api/v1/approvals/${approval.id}/decision`)
          .set(auth)
          .send({ decision: "granted", reason: "again" })
      ).status,
    ).toBe(409);

    const done = await until(async () => {
      const r = await http.get(`/api/v1/workflows/${workflowId}`).set(auth);
      return ["completed", "failed", "rejected", "cancelled"].includes(r.body.workflow.status)
        ? r.body
        : null;
    });
    expect(done.workflow.status).toBe("completed");

    const detail = await http.get(`/api/v1/tasks/${taskId}`).set(auth);
    expect(detail.status).toBe(200);
    expect(detail.body.task.status).toBe("completed");
    expect(detail.body.subtasks.length).toBeGreaterThan(0);
    expect(detail.body.agentRuns.length).toBeGreaterThan(2);
    expect(detail.body.testRuns.some((r: { status: string }) => r.status === "passed")).toBe(true);
    expect(detail.body.pullRequests).toHaveLength(1);
    const types = (detail.body.timeline as { eventType: string }[]).map((e) => e.eventType);
    expect(types).toContain("approval.granted");
    expect(types).toContain("workflow.completed");

    const summary = await http.get("/api/v1/intelligence/summary").set(auth);
    expect(summary.status).toBe(200);
    const recent = await http.get(`/api/v1/events?projectId=${projectId}`).set(auth);
    expect(recent.body.length).toBeGreaterThan(5);
    const audit = await http.get("/api/v1/audit/tool-invocations").set(auth);
    expect(audit.status).toBe(200);
  }, 150_000);

  it("streams events over SSE", async () => {
    const server = app.getHttpServer() as Server;
    if (!server.listening) await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const ac = new AbortController();
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/events/stream`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
      signal: ac.signal,
    });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    await http
      .post(`/api/v1/projects/${projectId}/decisions`)
      .set("Authorization", `Bearer ${ownerToken}`)
      .send({
        title: "Use Map for per-account totals",
        context: "Summary was quadratic",
        decision: "Group entries once with a Map",
        consequences: "Linear time",
      });
    let text = "";
    const end = Date.now() + 10_000;
    while (!text.includes("event: forge") && Date.now() < end) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    ac.abort();
    expect(text).toContain("event: forge");
  }, 30_000);
});
