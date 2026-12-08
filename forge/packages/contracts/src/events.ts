import { z } from "zod";

export const EVENT_TYPES = [
  "project.created",
  "project.updated",
  "repository.connected",
  "repository.webhook.received",
  "workflow.created",
  "workflow.started",
  "workflow.waiting_for_human",
  "workflow.completed",
  "workflow.failed",
  "workflow.cancelled",
  "task.created",
  "task.assigned",
  "task.status.changed",
  "task.attempt.failed",
  "task.completed",
  "agent.started",
  "agent.stopped",
  "agent.tool_requested",
  "agent.output.validated",
  "agent.output.rejected",
  "model.request.started",
  "model.request.completed",
  "model.request.failed",
  "model.cache.hit",
  "model.budget.exceeded",
  "sandbox.created",
  "sandbox.command.completed",
  "sandbox.destroyed",
  "tool.invoked",
  "test.run.started",
  "test.run.completed",
  "defect.detected",
  "review.completed",
  "pull_request.opened",
  "approval.requested",
  "approval.granted",
  "approval.rejected",
  "audit.policy.denied",
  "memory.recorded",
  "research.finding.recorded",
  "experiment.completed",
  "alert.raised",
] as const;
export const EventType = z.enum(EVENT_TYPES);
export type EventType = z.infer<typeof EventType>;

export const Actor = z.object({
  type: z.enum(["user", "agent", "system", "service"]),
  id: z.string(),
  name: z.string().optional(),
});
export type Actor = z.infer<typeof Actor>;

export const EventEnvelope = z.object({
  eventId: z.string(),
  eventType: EventType,
  occurredAt: z.string(),
  tenantId: z.string(),
  projectId: z.string().nullable(),
  workflowId: z.string().nullable(),
  taskId: z.string().nullable(),
  actor: Actor,
  data: z.record(z.string(), z.unknown()),
  correlationId: z.string().nullable(),
});
export type EventEnvelope = z.infer<typeof EventEnvelope>;
