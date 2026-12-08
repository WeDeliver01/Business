import { createHash } from "node:crypto";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import {
  canTransition,
  newId,
  TERMINAL_TASK_STATUSES,
  type AgentResult,
  type RiskTier,
  type TaskEnvelope,
  type TaskStatus,
} from "@forge/contracts";
import {
  agentRuns,
  agents,
  and,
  approvalRequests,
  artefacts,
  asc,
  costLedger,
  eq,
  inArray,
  isNull,
  projects,
  pullRequests,
  recordEvent,
  reviewFindings,
  sandboxes,
  sql,
  sum,
  taskDependencies,
  tasks,
  withTenant,
  workflows,
  type Database,
  type TenantTx,
} from "@forge/database";
import { KnowledgeGraph, type MemoryService } from "@forge/memory";
import { recordDeliveryInGraph, syncProfileToGraph } from "./graph-sync.js";
import { assertIndependentReviewer, PolicyViolation } from "@forge/policy";
import type { SandboxApi } from "@forge/sandbox";
import {
  profileRepository,
  runProjectTests,
  type GitHubClient,
  type RepositoryProfile,
  type ToolContext,
} from "@forge/tools";
import { loadAgent, ROLE_TO_AGENT, type AgentRuntime } from "@forge/agent-runtime";
import type { EngineeringActivities, PlannedSubtask } from "@forge/orchestration";

export interface ActivityDeps {
  db: Database;
  sandbox: SandboxApi;
  runtime: AgentRuntime;
  memory: MemoryService;
  github: GitHubClient | null;
  /** Clone source override for projects without a remote, keyed by project id (demo and tests). */
  sandboxImage?: string;
}

const REVIEWER_ROLES = new Set(["code-reviewer", "security-reviewer"]);
const SYSTEM_ACTOR = { type: "system" as const, id: "orchestrator", name: "FORGE orchestrator" };

function notFound(what: string): never {
  throw ApplicationFailure.nonRetryable(`${what} not found`, "NotFound");
}

function heartbeatWhile<T>(work: Promise<T>): Promise<T> {
  let ctx: Context | null = null;
  try {
    ctx = Context.current();
  } catch {
    return work;
  }
  const timer = setInterval(() => ctx!.heartbeat(), 15_000);
  return work.finally(() => clearInterval(timer));
}

function cancellationSignal(): AbortSignal | undefined {
  try {
    return Context.current().cancellationSignal;
  } catch {
    return undefined;
  }
}

async function loadProject(tx: TenantTx, projectId: string) {
  const [p] = await tx.select().from(projects).where(eq(projects.id, projectId)).limit(1);
  return p ?? notFound(`Project ${projectId}`);
}

async function loadTask(tx: TenantTx, taskId: string) {
  const [t] = await tx.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
  return t ?? notFound(`Task ${taskId}`);
}

function projectContext(p: typeof projects.$inferSelect): string {
  const profile = p.profile as Record<string, unknown>;
  const lines = [
    `# Project: ${p.name}`,
    p.description,
    `Default branch: ${p.defaultBranch}`,
    `Data classification: ${p.dataClassification}`,
  ];
  if (p.testCommand) lines.push(`Test command: ${p.testCommand}`);
  if (p.lintCommand) lines.push(`Lint command: ${p.lintCommand}`);
  if (p.buildCommand) lines.push(`Build command: ${p.buildCommand}`);
  if (p.sensitivePaths.length)
    lines.push(`Sensitive paths (changes need approval): ${p.sensitivePaths.join(", ")}`);
  if (profile.languages) lines.push(`Languages: ${JSON.stringify(profile.languages)}`);
  if (Array.isArray(profile.frameworks) && profile.frameworks.length)
    lines.push(`Frameworks: ${(profile.frameworks as string[]).join(", ")}`);
  if (Array.isArray(profile.modules) && profile.modules.length)
    lines.push(`Top-level modules: ${(profile.modules as string[]).slice(0, 40).join(", ")}`);
  return lines.filter(Boolean).join("\n");
}

function toolContextFor(
  p: typeof projects.$inferSelect,
  task: { id: string; riskLevel: string; workflowId: string | null },
  agent: ToolContext["agent"],
  deps: ActivityDeps,
  sandboxId: string | null,
): ToolContext {
  return {
    tenantId: p.tenantId,
    taskId: task.id,
    workflowId: task.workflowId ?? undefined,
    taskRisk: task.riskLevel as RiskTier,
    agent,
    sandbox: deps.sandbox,
    sandboxId: sandboxId ?? undefined,
    memory: deps.memory,
    project: {
      id: p.id,
      dataClassification: p.dataClassification as ToolContext["project"]["dataClassification"],
      sensitivePaths: p.sensitivePaths,
      isControlPlane: p.isControlPlane,
      testCommand: p.testCommand,
      lintCommand: p.lintCommand,
      buildCommand: p.buildCommand,
    },
  };
}

export function createActivities(deps: ActivityDeps): EngineeringActivities {
  const { db } = deps;
  const graph = new KnowledgeGraph(db);

  const setTaskStatusTx = async (
    tx: TenantTx,
    tenantId: string,
    taskId: string,
    to: TaskStatus,
    opts: { reason?: string; result?: AgentResult; agentId?: string } = {},
  ) => {
    const task = await loadTask(tx, taskId);
    const from = task.status as TaskStatus;
    if (from === to && !opts.result) return;
    if (!canTransition(from, to)) {
      if (TERMINAL_TASK_STATUSES.includes(from)) return;
      throw ApplicationFailure.nonRetryable(
        `Task ${taskId} cannot move from ${from} to ${to}`,
        "InvalidTransitionError",
      );
    }
    await tx
      .update(tasks)
      .set({
        status: to,
        statusReason: opts.reason ?? null,
        ...(opts.result ? { result: opts.result as unknown as Record<string, unknown> } : {}),
        ...(opts.agentId ? { assignedAgentId: opts.agentId } : {}),
        rowVersion: task.rowVersion + 1,
        updatedAt: new Date(),
      })
      .where(eq(tasks.id, taskId));
    if (from !== to) {
      await recordEvent(tx, tenantId, {
        eventType: "task.status.changed",
        actor: SYSTEM_ACTOR,
        projectId: task.projectId,
        workflowId: task.workflowId,
        taskId,
        data: { from, to, reason: opts.reason ?? null },
      });
      if (to === "completed")
        await recordEvent(tx, tenantId, {
          eventType: "task.completed",
          actor: SYSTEM_ACTOR,
          projectId: task.projectId,
          workflowId: task.workflowId,
          taskId,
          data: { summary: opts.result?.summary ?? null },
        });
    }
  };

  return {
    async startWorkflowRecord({ tenantId, workflowId, rootTaskId, temporalRunId }) {
      return withTenant(db, { tenantId }, async (tx) => {
        const [wf] = await tx.select().from(workflows).where(eq(workflows.id, workflowId)).limit(1);
        if (!wf) notFound(`Workflow ${workflowId}`);
        const task = await loadTask(tx, rootTaskId);
        const p = await loadProject(tx, wf.projectId);
        if (wf.status === "created" || wf.status === "queued") {
          await tx
            .update(workflows)
            .set({ status: "running", temporalRunId, updatedAt: new Date() })
            .where(eq(workflows.id, workflowId));
          await recordEvent(tx, tenantId, {
            eventType: "workflow.started",
            actor: SYSTEM_ACTOR,
            projectId: wf.projectId,
            workflowId,
            taskId: rootTaskId,
            data: { kind: wf.kind, temporalRunId },
          });
        }
        if (task.status === "queued" || task.status === "ready" || task.status === "draft") {
          if (task.status === "draft") await setTaskStatusTx(tx, tenantId, rootTaskId, "ready");
          if (task.status !== "queued") await setTaskStatusTx(tx, tenantId, rootTaskId, "queued");
          await setTaskStatusTx(tx, tenantId, rootTaskId, "running");
        }
        return {
          title: task.title,
          riskLevel: task.riskLevel as RiskTier,
          hasRepository: Boolean(p.repositoryUrl || p.repositoryFullName),
        };
      });
    },

    async prepareWorkspace({ tenantId, projectId, workflowId, taskId }) {
      const existing = await withTenant(db, { tenantId }, (tx) =>
        tx
          .select()
          .from(sandboxes)
          .where(and(eq(sandboxes.taskId, taskId), eq(sandboxes.status, "active")))
          .limit(1),
      );
      if (existing[0]) {
        const info = await deps.sandbox.info(existing[0].id).catch(() => null);
        if (info) return { sandboxId: info.id, commitSha: info.commitSha, branch: info.branch };
      }
      const p = await withTenant(db, { tenantId }, (tx) => loadProject(tx, projectId));
      let url = p.repositoryUrl ?? "";
      let token: string | undefined;
      if (p.repositoryFullName && deps.github) {
        url = `https://github.com/${p.repositoryFullName}.git`;
        token = await deps.github.token();
      }
      if (!url) throw ApplicationFailure.nonRetryable("The project has no repository URL", "NotFound");
      const info = await heartbeatWhile(
        deps.sandbox.create({
          tenantId,
          projectId,
          taskId,
          repository: { url, ref: p.defaultBranch, token },
          branch: `forge/wf-${workflowId.toLowerCase()}`,
          image: deps.sandboxImage ?? "forge-sandbox:latest",
          network: "none",
          allowedCommands: [p.testCommand, p.lintCommand, p.buildCommand].filter((c): c is string =>
            Boolean(c),
          ),
          limits: {
            cpus: 2,
            memoryMb: 2048,
            pids: 512,
            diskMb: 4096,
            commandTimeoutMs: 900_000,
            maxOutputBytes: 2_000_000,
          },
        }),
      );
      // Onboarding is deterministic: profile the repository once, without a model.
      let profilePatch: Partial<typeof projects.$inferInsert> = {};
      let freshProfile: RepositoryProfile | null = null;
      if (Object.keys(p.profile).length === 0) {
        const profile = await profileRepository(deps.sandbox, info.id).catch(() => null);
        freshProfile = profile;
        if (profile) {
          profilePatch = {
            profile: profile as unknown as Record<string, unknown>,
            testCommand: p.testCommand ?? profile.commands.test ?? null,
            lintCommand: p.lintCommand ?? profile.commands.lint ?? null,
            buildCommand: p.buildCommand ?? profile.commands.build ?? null,
            sensitivePaths: [...new Set([...p.sensitivePaths, ...profile.sensitivePaths])],
            runtimeStack: profile.frameworks,
          };
        }
      }
      await withTenant(db, { tenantId }, async (tx) => {
        await tx
          .insert(sandboxes)
          .values({
            id: info.id,
            tenantId,
            projectId,
            taskId,
            driver: info.driver,
            image: info.image,
            status: "active",
            commitSha: info.commitSha,
            branch: info.branch,
            limits: info.limits,
          })
          .onConflictDoNothing();
        if (Object.keys(profilePatch).length)
          await tx
            .update(projects)
            .set({ ...profilePatch, updatedAt: new Date() })
            .where(eq(projects.id, projectId));
        await recordEvent(tx, tenantId, {
          eventType: "sandbox.created",
          actor: SYSTEM_ACTOR,
          projectId,
          workflowId,
          taskId,
          data: {
            sandboxId: info.id,
            driver: info.driver,
            commitSha: info.commitSha,
            branch: info.branch,
            network: info.network,
          },
        });
      });
      if (freshProfile) {
        // Best effort: the graph is derived data and can be rebuilt from the next profile.
        await syncProfileToGraph(
          graph,
          tenantId,
          { id: projectId, name: p.name, repository: p.repositoryFullName ?? p.repositoryUrl ?? p.slug },
          freshProfile,
        ).catch(() => undefined);
      }
      return { sandboxId: info.id, commitSha: info.commitSha, branch: info.branch };
    },

    async runAgentTask({ tenantId, projectId, workflowId, taskId, agentSlug, sandboxId, attempt, inputs }) {
      const slug = ROLE_TO_AGENT[agentSlug] ?? agentSlug;
      const { p, task, agent, authors } = await withTenant(db, { tenantId }, async (tx) => {
        const p = await loadProject(tx, projectId);
        const task = await loadTask(tx, taskId);
        const agent = (await loadAgent(tx, slug)) ?? notFound(`Agent ${slug}`);
        const authors = REVIEWER_ROLES.has(agent.role)
          ? (
              await tx
                .selectDistinct({ id: agentRuns.agentId, role: agents.role })
                .from(agentRuns)
                .innerJoin(agents, eq(agents.id, agentRuns.agentId))
                .where(eq(agentRuns.taskId, taskId))
            )
              .filter((r) => !REVIEWER_ROLES.has(r.role) && r.role !== "project-director")
              .map((r) => r.id)
          : [];
        return { p, task, agent, authors };
      });
      if (agent.status !== "active")
        throw ApplicationFailure.nonRetryable(`Agent ${slug} is ${agent.status}`, "PolicyViolation");
      try {
        if (REVIEWER_ROLES.has(agent.role)) assertIndependentReviewer(authors, agent.id);
      } catch (e) {
        if (e instanceof PolicyViolation) throw ApplicationFailure.nonRetryable(e.message, "PolicyViolation");
        throw e;
      }
      const info = sandboxId ? await deps.sandbox.info(sandboxId) : null;
      const envelope: TaskEnvelope = {
        tenantId,
        projectId,
        workflowId,
        taskId,
        title: task.title,
        objective: task.objective,
        acceptanceCriteria: task.acceptanceCriteria,
        riskLevel: task.riskLevel as RiskTier,
        inputs,
        workspaceId: sandboxId ?? undefined,
        repositoryRef: info
          ? { fullName: p.repositoryFullName ?? p.slug, commitSha: info.commitSha, branch: info.branch }
          : undefined,
        budget: {
          maxUsd: task.budget.maxUsd,
          maxInputTokens: task.budget.maxInputTokens,
          maxOutputTokens: task.budget.maxOutputTokens,
        },
      };
      const grant = {
        agentId: agent.id,
        name: agent.name,
        permissionLevel: agent.permissionLevel,
        allowedTools: agent.allowedTools,
        deniedTools: agent.deniedTools,
        maxDataClassification: agent.maxDataClassification,
      };
      const out = await heartbeatWhile(
        deps.runtime.run({
          agent,
          envelope,
          toolContext: toolContextFor(p, task, grant, deps, sandboxId),
          attempt,
          projectContext: projectContext(p),
          signal: cancellationSignal(),
          correlationId: workflowId,
        }),
      );
      await withTenant(db, { tenantId }, async (tx) => {
        await recordEvent(tx, tenantId, {
          eventType: "task.assigned",
          actor: SYSTEM_ACTOR,
          projectId,
          workflowId,
          taskId,
          data: { agent: agent.slug, version: agent.version, runId: out.runId, attempt },
        });
        if (REVIEWER_ROLES.has(agent.role)) {
          if (out.result.verdict && out.result.verdict !== "approve") {
            for (const f of out.result.findings) {
              const ref = f.evidence.find((e) => e.kind === "file")?.ref ?? null;
              const [file, line] = ref ? ref.split(":") : [null, null];
              await tx.insert(reviewFindings).values({
                id: newId(),
                tenantId,
                projectId,
                taskId,
                reviewerAgentId: agent.id,
                severity: out.result.verdict === "reject" ? "high" : "medium",
                file: file ?? null,
                line: line ? Number(line) || null : null,
                message: f.summary,
              });
            }
          }
          await recordEvent(tx, tenantId, {
            eventType: "review.completed",
            actor: { type: "agent", id: agent.id, name: agent.name },
            projectId,
            workflowId,
            taskId,
            data: {
              verdict: out.result.verdict ?? null,
              summary: out.result.summary,
              findings: out.result.findings.length,
            },
          });
        }
        for (const a of out.result.artefacts) {
          await tx.insert(artefacts).values({
            id: newId(),
            tenantId,
            projectId,
            taskId,
            kind: a.kind,
            name: a.name,
            content: a.content,
            sha256: createHash("sha256").update(a.content).digest("hex"),
            bytes: Buffer.byteLength(a.content),
          });
        }
      });
      return {
        runId: out.runId,
        agentId: agent.id,
        agentSlug: agent.slug,
        result: out.result,
        costUsd: out.costUsd,
        pendingApprovals: out.pendingApprovals,
        models: out.models,
      };
    },

    async createSubtasks({ tenantId, projectId, workflowId, parentTaskId, plan, createdBy }) {
      return withTenant(db, { tenantId }, async (tx) => {
        const parent = await loadTask(tx, parentTaskId);
        const existing = await tx
          .select()
          .from(tasks)
          .where(eq(tasks.parentTaskId, parentTaskId))
          .orderBy(asc(tasks.createdAt), asc(tasks.id));
        const deps = existing.length
          ? await tx
              .select()
              .from(taskDependencies)
              .where(
                inArray(
                  taskDependencies.taskId,
                  existing.map((t) => t.id),
                ),
              )
          : [];
        if (existing.length) {
          return existing.map((t): PlannedSubtask => ({
            id: t.id,
            title: t.title,
            role: t.role ?? "backend-engineer",
            riskLevel: t.riskLevel as RiskTier,
            dependsOn: deps.filter((d) => d.taskId === t.id).map((d) => d.dependsOnTaskId),
          }));
        }
        const ids = plan.map(() => newId());
        const out: PlannedSubtask[] = [];
        for (const [i, step] of plan.entries()) {
          const role = ROLE_TO_AGENT[step.role] ? step.role : "backend-engineer";
          // Subtasks never get a lower risk than the paths they touch will imply; the parent's risk is a floor.
          const riskLevel = (
            ["low", "moderate", "high", "critical"].indexOf(step.riskLevel) >=
            ["low", "moderate", "high", "critical"].indexOf(parent.riskLevel)
              ? step.riskLevel
              : parent.riskLevel
          ) as RiskTier;
          await tx.insert(tasks).values({
            id: ids[i]!,
            tenantId,
            projectId,
            parentTaskId,
            workflowId,
            title: step.title.slice(0, 200),
            objective: step.objective,
            kind: "implementation",
            role,
            acceptanceCriteria: step.acceptanceCriteria,
            riskLevel,
            status: "queued",
            budget: parent.budget,
            createdBy,
          });
          const dependsOn = step.dependsOn.map((d) => ids[d]!).filter(Boolean);
          for (const d of dependsOn)
            await tx.insert(taskDependencies).values({ tenantId, taskId: ids[i]!, dependsOnTaskId: d });
          await recordEvent(tx, tenantId, {
            eventType: "task.created",
            actor: { type: "agent", id: createdBy, name: "Project Director" },
            projectId,
            workflowId,
            taskId: ids[i]!,
            data: { title: step.title, role, riskLevel, parentTaskId },
          });
          out.push({ id: ids[i]!, title: step.title, role, riskLevel, dependsOn });
        }
        return out;
      });
    },

    async setTaskStatus({ tenantId, taskId, status, reason, result, agentId }) {
      await withTenant(db, { tenantId }, (tx) =>
        setTaskStatusTx(tx, tenantId, taskId, status as TaskStatus, { reason, result, agentId }),
      );
    },

    async setWorkflowStatus({ tenantId, workflowId, status, reason }) {
      await withTenant(db, { tenantId }, async (tx) => {
        const [wf] = await tx.select().from(workflows).where(eq(workflows.id, workflowId)).limit(1);
        if (!wf || wf.status === status) return;
        await tx.update(workflows).set({ status, updatedAt: new Date() }).where(eq(workflows.id, workflowId));
        if (status === "waiting_for_human") {
          await recordEvent(tx, tenantId, {
            eventType: "workflow.waiting_for_human",
            actor: SYSTEM_ACTOR,
            projectId: wf.projectId,
            workflowId,
            data: { reason: reason ?? null },
          });
        }
      });
    },

    async requestApproval({
      tenantId,
      projectId,
      workflowId,
      taskId,
      action,
      risk,
      summary,
      detail,
      requestedBy,
    }) {
      const actionKey = `${action}:${taskId}`;
      return withTenant(db, { tenantId }, async (tx) => {
        const [prior] = await tx
          .select()
          .from(approvalRequests)
          .where(
            and(
              eq(approvalRequests.actionKey, actionKey),
              inArray(approvalRequests.status, ["pending", "granted"]),
            ),
          )
          .orderBy(sql`created_at desc`)
          .limit(1);
        if (prior) return { approvalId: prior.id };
        const id = newId();
        await tx.insert(approvalRequests).values({
          id,
          tenantId,
          projectId,
          workflowId,
          taskId,
          actionKey,
          action,
          risk,
          summary: summary.slice(0, 1000),
          detail: { ...detail, diff: detail.diff?.slice(0, 200_000) },
          requestedBy,
          expiresAt: new Date(Date.now() + 7 * 86_400_000),
        });
        await recordEvent(tx, tenantId, {
          eventType: "approval.requested",
          actor: requestedBy,
          projectId,
          workflowId,
          taskId,
          data: { approvalId: id, action, risk, summary },
        });
        return { approvalId: id };
      });
    },

    async getApprovalStatus({ tenantId, approvalId }) {
      return withTenant(db, { tenantId }, async (tx) => {
        const [a] = await tx
          .select()
          .from(approvalRequests)
          .where(eq(approvalRequests.id, approvalId))
          .limit(1);
        if (!a) notFound(`Approval ${approvalId}`);
        const expired = a.status === "pending" && a.expiresAt && a.expiresAt.getTime() < Date.now();
        return { status: expired ? "expired" : a.status, decidedBy: a.decidedBy, reason: a.reason };
      });
    },

    async runVerification({ tenantId, projectId, workflowId, taskId, sandboxId }) {
      const { p, task } = await withTenant(db, { tenantId }, async (tx) => ({
        p: await loadProject(tx, projectId),
        task: await loadTask(tx, taskId),
      }));
      const d = await deps.sandbox.diff(sandboxId);
      if (!p.testCommand)
        return {
          status: "skipped" as const,
          passed: 0,
          failed: 0,
          testRunId: null,
          files: d.files,
          diff: d.diff.slice(0, 200_000),
        };
      const ctx = toolContextFor(
        p,
        { ...task, workflowId },
        {
          agentId: "verifier",
          name: "FORGE verifier",
          permissionLevel: "experiment",
          allowedTools: [],
          deniedTools: [],
          maxDataClassification: "restricted",
        },
        deps,
        sandboxId,
      );
      const r = await heartbeatWhile(runProjectTests(db, ctx));
      return {
        status: r.status,
        passed: r.passed,
        failed: r.failed,
        testRunId: r.id,
        files: d.files,
        diff: d.diff.slice(0, 200_000),
      };
    },

    async openPullRequest({ tenantId, projectId, workflowId, taskId, sandboxId, title, body }) {
      const key = `pr:${workflowId}`;
      const [prior] = await withTenant(db, { tenantId }, (tx) =>
        tx.select().from(pullRequests).where(eq(pullRequests.idempotencyKey, key)).limit(1),
      );
      if (prior)
        return {
          status: prior.status,
          url: prior.url ?? undefined,
          number: prior.number ?? undefined,
          branch: prior.branch,
          headSha: prior.headSha ?? "",
        };
      const p = await withTenant(db, { tenantId }, (tx) => loadProject(tx, projectId));
      const d = await deps.sandbox.diff(sandboxId);
      const info = await deps.sandbox.info(sandboxId);
      let headSha = info.commitSha;
      if (d.files.length)
        headSha = (
          await deps.sandbox.commit(sandboxId, `${title}\n\n${body}`, {
            name: "FORGE",
            email: "forge@localhost",
          })
        ).sha;
      let status = "local";
      let url: string | undefined;
      let number: number | undefined;
      if (p.repositoryFullName && deps.github) {
        await deps.sandbox.push(
          sandboxId,
          `https://github.com/${p.repositoryFullName}.git`,
          await deps.github.token(),
        );
        const pr = await deps.github.ensurePullRequest({
          repo: p.repositoryFullName,
          head: info.branch,
          base: p.defaultBranch,
          title,
          body,
          draft: true,
        });
        status = pr.state === "open" ? "open" : pr.state;
        url = pr.url;
        number = pr.number;
      }
      await withTenant(db, { tenantId }, async (tx) => {
        const inserted = await tx
          .insert(pullRequests)
          .values({
            id: newId(),
            tenantId,
            projectId,
            taskId,
            workflowId,
            repository: p.repositoryFullName ?? p.repositoryUrl ?? p.slug,
            number: number ?? null,
            url: url ?? null,
            branch: info.branch,
            headSha,
            status,
            idempotencyKey: key,
          })
          .onConflictDoNothing()
          .returning({ id: pullRequests.id });
        if (inserted[0]) {
          await tx.insert(artefacts).values({
            id: newId(),
            tenantId,
            projectId,
            taskId,
            kind: "patch",
            name: `${info.branch}.diff`,
            content: d.diff,
            sha256: createHash("sha256").update(d.diff).digest("hex"),
            bytes: Buffer.byteLength(d.diff),
          });
          await recordEvent(tx, tenantId, {
            eventType: "pull_request.opened",
            actor: SYSTEM_ACTOR,
            projectId,
            workflowId,
            taskId,
            data: {
              status,
              url: url ?? null,
              number: number ?? null,
              branch: info.branch,
              headSha,
              files: d.files,
            },
          });
        }
      });
      const testFiles = Array.isArray(p.profile.testFiles) ? (p.profile.testFiles as string[]) : [];
      await recordDeliveryInGraph(graph, tenantId, projectId, {
        branch: info.branch,
        url: url ?? null,
        taskId,
        taskTitle: title,
        files: d.files,
        testFiles,
      }).catch(() => undefined);
      return { status, url, number, branch: info.branch, headSha };
    },

    async recordLearning({ tenantId, projectId, workflowId, rootTaskId, outcome, summary, evidence }) {
      const marker = `workflow:${workflowId}`;
      const existing = await deps.memory.list(tenantId, { projectId, memoryClass: "episodic", limit: 200 });
      if (existing.some((m) => m.tags.includes(marker))) return;
      await deps.memory.record(
        tenantId,
        {
          projectId,
          memoryClass: "episodic",
          title: `Workflow ${outcome}: ${summary.slice(0, 120)}`,
          content: summary,
          status: evidence.some((e) => e.ref) ? "verified" : "hypothesis",
          confidence: 0.8,
          sources: evidence
            .filter((e) => e.ref)
            .map((e) => ({ kind: e.kind, ref: e.ref, retrievedAt: new Date().toISOString() })),
          dataClassification: "internal",
          tags: [marker, `task:${rootTaskId}`, "outcome"],
        },
        SYSTEM_ACTOR,
      );
    },

    async finishWorkflow({ tenantId, workflowId, rootTaskId, status, reason, actor }) {
      await withTenant(db, { tenantId }, async (tx) => {
        const [wf] = await tx.select().from(workflows).where(eq(workflows.id, workflowId)).limit(1);
        if (!wf) notFound(`Workflow ${workflowId}`);
        const [spent] = await tx
          .select({ total: sum(costLedger.amountUsd) })
          .from(costLedger)
          .where(eq(costLedger.workflowId, workflowId));
        if (!["completed", "failed", "cancelled", "rejected"].includes(wf.status)) {
          await tx
            .update(workflows)
            .set({ status, spentUsd: Number(spent?.total ?? 0), updatedAt: new Date(), closedAt: new Date() })
            .where(eq(workflows.id, workflowId));
          await recordEvent(tx, tenantId, {
            eventType:
              status === "completed"
                ? "workflow.completed"
                : status === "cancelled"
                  ? "workflow.cancelled"
                  : "workflow.failed",
            actor,
            projectId: wf.projectId,
            workflowId,
            taskId: rootTaskId,
            data: { status, reason, spentUsd: Number(spent?.total ?? 0) },
          });
        }
        const rootTo: TaskStatus =
          status === "completed" ? "completed" : status === "cancelled" ? "cancelled" : "failed";
        await setTaskStatusTx(tx, tenantId, rootTaskId, rootTo, { reason });
        const open = await tx
          .select()
          .from(tasks)
          .where(
            and(
              eq(tasks.workflowId, workflowId),
              inArray(tasks.status, [
                "queued",
                "running",
                "waiting_for_human",
                "waiting_for_tool",
                "blocked",
                "review",
                "ready",
                "draft",
              ]),
            ),
          );
        for (const t of open)
          if (t.id !== rootTaskId && canTransition(t.status as TaskStatus, "cancelled"))
            await setTaskStatusTx(tx, tenantId, t.id, "cancelled", { reason: `Workflow ${status}` });
        await tx
          .update(approvalRequests)
          .set({ status: "cancelled", reason: `Workflow ${status}` })
          .where(and(eq(approvalRequests.workflowId, workflowId), eq(approvalRequests.status, "pending")));
      });
    },

    async destroyWorkspace({ tenantId, sandboxId }) {
      await deps.sandbox.destroy(sandboxId).catch(() => undefined);
      await withTenant(db, { tenantId }, async (tx) => {
        const [s] = await tx
          .update(sandboxes)
          .set({ status: "destroyed", destroyedAt: new Date() })
          .where(and(eq(sandboxes.id, sandboxId), isNull(sandboxes.destroyedAt)))
          .returning();
        if (s)
          await recordEvent(tx, tenantId, {
            eventType: "sandbox.destroyed",
            actor: SYSTEM_ACTOR,
            projectId: s.projectId,
            taskId: s.taskId,
            data: { sandboxId },
          });
      });
    },
  };
}
