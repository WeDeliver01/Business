import { createHash } from "node:crypto";
import { ConflictException, ServiceUnavailableException } from "@nestjs/common";
import { z } from "zod";
import { CreateTaskInput, newId, type TaskKind } from "@forge/contracts";
import { and, eq, idempotencyKeys, recordEvent, tasks, workflows } from "@forge/database";
import type { AuthUser } from "../auth/auth.js";
import type { ApiContext } from "../context.js";
import { assertProjectAccess, tx } from "./http.js";

export const LaunchTaskBody = CreateTaskInput.omit({ projectId: true }).extend({
  requirePlanApproval: z.boolean().default(false),
});
export type LaunchTaskBody = z.infer<typeof LaunchTaskBody>;

/** Which single agent runs a task of each kind; everything else gets the full engineering workflow. */
const SINGLE_AGENT: Partial<Record<TaskKind, { agent: string; workspace: boolean }>> = {
  research: { agent: "research-analyst", workspace: false },
  investigation: { agent: "software-architect", workspace: true },
  review: { agent: "code-reviewer", workspace: true },
  verification: { agent: "qa-engineer", workspace: true },
  documentation: { agent: "documentation-writer", workspace: true },
  experiment: { agent: "performance-engineer", workspace: true },
};

export interface LaunchResult {
  taskId: string;
  workflowId: string;
  temporalWorkflowId: string;
}

/**
 * Records a task and its workflow in one transaction, then starts the durable workflow. A repeated
 * Idempotency-Key returns the first result instead of starting a second workflow.
 */
export async function launchTask(
  ctx: ApiContext,
  user: AuthUser,
  projectId: string,
  input: LaunchTaskBody,
  idemKey?: string,
): Promise<LaunchResult> {
  const requestHash = createHash("sha256").update(JSON.stringify({ projectId, input })).digest("hex");
  const single =
    SINGLE_AGENT[input.kind] ??
    (input.assignedAgentSlug ? { agent: input.assignedAgentSlug, workspace: true } : undefined);
  const created = await tx(ctx, user, async (t) => {
    await assertProjectAccess(t, user, projectId, "engineer");
    if (idemKey) {
      const [prior] = await t
        .select()
        .from(idempotencyKeys)
        .where(and(eq(idempotencyKeys.key, idemKey), eq(idempotencyKeys.scope, "task.create")))
        .limit(1);
      if (prior) {
        if (prior.requestHash !== requestHash)
          throw new ConflictException("Idempotency key reused with a different request");
        return { replay: prior.response as unknown as LaunchResult };
      }
    }
    const taskId = newId();
    const workflowId = newId();
    const kind = single ? "agent_task" : "engineering";
    const temporalWorkflowId = `${kind}-${workflowId}`;
    await t.insert(workflows).values({
      id: workflowId,
      tenantId: user.tenantId,
      projectId,
      kind,
      status: "created",
      rootTaskId: taskId,
      temporalWorkflowId,
      budgetUsd: input.budget.maxUsd,
      createdBy: user.id,
    });
    await t.insert(tasks).values({
      id: taskId,
      tenantId: user.tenantId,
      projectId,
      workflowId,
      parentTaskId: input.parentTaskId ?? null,
      title: input.title,
      objective: input.objective,
      kind: input.kind,
      role: single?.agent ?? "project-director",
      acceptanceCriteria: input.acceptanceCriteria,
      riskLevel: input.riskLevel,
      priority: input.priority,
      status: "queued",
      budget: input.budget,
      dueAt: input.dueAt ? new Date(input.dueAt) : null,
      contextRefs: input.contextRefs,
      createdBy: user.id,
    });
    const actor = { type: "user" as const, id: user.id, name: user.name };
    await recordEvent(t, user.tenantId, {
      eventType: "workflow.created",
      actor,
      projectId,
      workflowId,
      taskId,
      data: { kind, title: input.title },
    });
    await recordEvent(t, user.tenantId, {
      eventType: "task.created",
      actor,
      projectId,
      workflowId,
      taskId,
      data: { title: input.title, kind: input.kind, riskLevel: input.riskLevel },
    });
    const response: LaunchResult = { taskId, workflowId, temporalWorkflowId };
    if (idemKey)
      await t.insert(idempotencyKeys).values({
        tenantId: user.tenantId,
        key: idemKey,
        scope: "task.create",
        requestHash,
        response: { ...response },
      });
    return { replay: null, response };
  });
  if (created.replay) return created.replay;
  const { response } = created;
  const requestedBy = { type: "user" as const, id: user.id, name: user.name };
  try {
    if (single) {
      await ctx.orchestrator.startAgentTask(response.temporalWorkflowId, {
        tenantId: user.tenantId,
        projectId,
        workflowId: response.workflowId,
        taskId: response.taskId,
        agentSlug: single.agent,
        needsWorkspace: single.workspace,
        requestedBy,
      });
    } else {
      await ctx.orchestrator.startEngineering(response.temporalWorkflowId, {
        tenantId: user.tenantId,
        projectId,
        workflowId: response.workflowId,
        rootTaskId: response.taskId,
        requestedBy,
        requirePlanApproval: input.requirePlanApproval,
      });
    }
  } catch (err) {
    await tx(ctx, user, async (t) => {
      await t
        .update(workflows)
        .set({ status: "failed", closedAt: new Date() })
        .where(eq(workflows.id, response.workflowId));
      await t
        .update(tasks)
        .set({ status: "failed", statusReason: "Workflow engine unavailable" })
        .where(eq(tasks.id, response.taskId));
    });
    throw new ServiceUnavailableException(
      `The task was recorded but could not start: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return response;
}
