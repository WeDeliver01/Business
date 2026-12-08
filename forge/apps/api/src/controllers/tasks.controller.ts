import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { z } from "zod";
import {
  agentRuns,
  agents,
  and,
  approvalRequests,
  artefacts,
  asc,
  desc,
  eq,
  events,
  inArray,
  isNull,
  lt,
  or,
  pullRequests,
  recordEvent,
  reviewFindings,
  taskDependencies,
  tasks,
  testRuns,
  toolInvocations,
  workflows,
  type TenantTx,
} from "@forge/database";
import { CurrentUser, MinRole, type AuthUser } from "../auth/auth.js";
import { accessibleProjectIds, assertProjectAccess, page, pageParams, parse, tx } from "../common/http.js";
import { launchTask, LaunchTaskBody } from "../common/launch.js";
import { CTX, type ApiContext } from "../context.js";

@Controller()
export class TasksController {
  constructor(@Inject(CTX) private readonly ctx: ApiContext) {}

  @Post("projects/:projectId/tasks")
  @MinRole("engineer")
  async create(
    @CurrentUser() user: AuthUser,
    @Param("projectId") projectId: string,
    @Body() body: unknown,
    @Headers("idempotency-key") idemKey?: string,
  ) {
    return launchTask(this.ctx, user, projectId, parse(LaunchTaskBody, body), idemKey);
  }

  @Get("tasks")
  async list(
    @CurrentUser() user: AuthUser,
    @Query()
    q: { projectId?: string; status?: string; includeSubtasks?: string; limit?: string; cursor?: string },
  ) {
    const { limit, cursor } = pageParams(q);
    return tx(this.ctx, user, async (t) => {
      const allowed = await accessibleProjectIds(t, user);
      if (q.projectId) await assertProjectAccess(t, user, q.projectId);
      const rows = await t
        .select()
        .from(tasks)
        .where(
          and(
            q.projectId
              ? eq(tasks.projectId, q.projectId)
              : allowed
                ? inArray(tasks.projectId, allowed.length ? allowed : ["-"])
                : undefined,
            q.status ? inArray(tasks.status, q.status.split(",")) : undefined,
            q.includeSubtasks === "true" ? undefined : isNull(tasks.parentTaskId),
            cursor ? lt(tasks.id, cursor) : undefined,
          ),
        )
        .orderBy(desc(tasks.id))
        .limit(limit + 1);
      return page(rows, limit);
    });
  }

  private async loadTask(t: TenantTx, user: AuthUser, id: string) {
    const [task] = await t.select().from(tasks).where(eq(tasks.id, id)).limit(1);
    if (!task) throw new NotFoundException("Task not found");
    await assertProjectAccess(t, user, task.projectId);
    return task;
  }

  @Get("tasks/:id")
  async get(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    const detail = await tx(this.ctx, user, async (t) => {
      const task = await this.loadTask(t, user, id);
      const subtasks = await t
        .select()
        .from(tasks)
        .where(eq(tasks.parentTaskId, id))
        .orderBy(asc(tasks.createdAt), asc(tasks.id));
      const taskIds = [id, ...subtasks.map((s) => s.id)];
      const [workflow] = task.workflowId
        ? await t.select().from(workflows).where(eq(workflows.id, task.workflowId))
        : [];
      const deps = await t.select().from(taskDependencies).where(inArray(taskDependencies.taskId, taskIds));
      const runs = await t
        .select({ run: agentRuns, agentName: agents.name, agentSlug: agents.slug })
        .from(agentRuns)
        .innerJoin(agents, eq(agents.id, agentRuns.agentId))
        .where(inArray(agentRuns.taskId, taskIds))
        .orderBy(asc(agentRuns.startedAt));
      const timeline = await t
        .select()
        .from(events)
        .where(
          task.workflowId
            ? or(eq(events.workflowId, task.workflowId), inArray(events.taskId, taskIds))
            : inArray(events.taskId, taskIds),
        )
        .orderBy(asc(events.occurredAt), asc(events.id))
        .limit(1000);
      const tools = await t
        .select()
        .from(toolInvocations)
        .where(inArray(toolInvocations.taskId, taskIds))
        .orderBy(asc(toolInvocations.createdAt))
        .limit(500);
      const tests = await t
        .select()
        .from(testRuns)
        .where(inArray(testRuns.taskId, taskIds))
        .orderBy(desc(testRuns.createdAt));
      const approvals = await t
        .select()
        .from(approvalRequests)
        .where(inArray(approvalRequests.taskId, taskIds))
        .orderBy(desc(approvalRequests.createdAt));
      const findings = await t.select().from(reviewFindings).where(inArray(reviewFindings.taskId, taskIds));
      const files = await t
        .select({
          id: artefacts.id,
          taskId: artefacts.taskId,
          kind: artefacts.kind,
          name: artefacts.name,
          bytes: artefacts.bytes,
          createdAt: artefacts.createdAt,
        })
        .from(artefacts)
        .where(inArray(artefacts.taskId, taskIds));
      const prs = task.workflowId
        ? await t.select().from(pullRequests).where(eq(pullRequests.workflowId, task.workflowId))
        : [];
      return {
        task,
        subtasks,
        dependencies: deps,
        workflow: workflow ?? null,
        agentRuns: runs.map((r) => ({ ...r.run, agentName: r.agentName, agentSlug: r.agentSlug })),
        timeline,
        toolInvocations: tools,
        testRuns: tests,
        approvals,
        reviewFindings: findings,
        artefacts: files,
        pullRequests: prs,
      };
    });
    const live =
      detail.workflow && !["completed", "failed", "cancelled", "rejected"].includes(detail.workflow.status)
        ? await this.ctx.orchestrator.status(detail.workflow.temporalWorkflowId).catch(() => null)
        : null;
    return { ...detail, live };
  }

  @Get("artefacts/:id")
  async artefact(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return tx(this.ctx, user, async (t) => {
      const [a] = await t.select().from(artefacts).where(eq(artefacts.id, id)).limit(1);
      if (!a) throw new NotFoundException("Artefact not found");
      await assertProjectAccess(t, user, a.projectId);
      return a;
    });
  }

  private async loadWorkflow(user: AuthUser, id: string, minRole: "viewer" | "engineer" = "engineer") {
    return tx(this.ctx, user, async (t) => {
      const [wf] = await t.select().from(workflows).where(eq(workflows.id, id)).limit(1);
      if (!wf) throw new NotFoundException("Workflow not found");
      await assertProjectAccess(t, user, wf.projectId, minRole);
      return wf;
    });
  }

  @Get("workflows/:id")
  async workflow(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    const wf = await this.loadWorkflow(user, id, "viewer");
    return {
      workflow: wf,
      live: await this.ctx.orchestrator.status(wf.temporalWorkflowId).catch(() => null),
    };
  }

  @Post("workflows/:id/:action")
  @MinRole("engineer")
  async control(
    @CurrentUser() user: AuthUser,
    @Param("id") id: string,
    @Param("action") action: string,
    @Body() body: unknown,
  ) {
    const { reason } = parse(z.object({ reason: z.string().max(1000).optional() }), body);
    const wf = await this.loadWorkflow(user, id);
    if (action === "pause") await this.ctx.orchestrator.pause(wf.temporalWorkflowId, user.id);
    else if (action === "resume") await this.ctx.orchestrator.resume(wf.temporalWorkflowId, user.id);
    else if (action === "cancel") await this.ctx.orchestrator.cancel(wf.temporalWorkflowId, user.id, reason);
    else throw new NotFoundException("Unknown action");
    await tx(this.ctx, user, async (t) => {
      if (action !== "cancel")
        await t
          .update(workflows)
          .set({ status: action === "pause" ? "paused" : "running", updatedAt: new Date() })
          .where(eq(workflows.id, id));
      await recordEvent(t, user.tenantId, {
        eventType: "task.status.changed",
        actor: { type: "user", id: user.id, name: user.name },
        projectId: wf.projectId,
        workflowId: id,
        taskId: wf.rootTaskId,
        data: { control: action, reason: reason ?? null },
      });
    });
    return { ok: true };
  }
}
