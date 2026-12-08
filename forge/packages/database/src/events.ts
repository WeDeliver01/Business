import { newId, type Actor, type EventEnvelope, type EventType } from "@forge/contracts";
import { events } from "./schema.js";
import type { TenantTx } from "./client.js";

export interface RecordEventInput {
  eventType: EventType;
  actor: Actor;
  projectId?: string | null;
  workflowId?: string | null;
  taskId?: string | null;
  data?: Record<string, unknown>;
  correlationId?: string | null;
}

/** Appends to the event history inside the caller's transaction, so the event commits with the change. */
export async function recordEvent(
  tx: TenantTx,
  tenantId: string,
  input: RecordEventInput,
): Promise<EventEnvelope> {
  const row = {
    id: newId(),
    tenantId,
    projectId: input.projectId ?? null,
    workflowId: input.workflowId ?? null,
    taskId: input.taskId ?? null,
    eventType: input.eventType,
    actor: input.actor,
    data: input.data ?? {},
    correlationId: input.correlationId ?? null,
  };
  const [inserted] = await tx.insert(events).values(row).returning({ occurredAt: events.occurredAt });
  return {
    eventId: row.id,
    eventType: row.eventType,
    occurredAt: (inserted?.occurredAt ?? new Date()).toISOString(),
    tenantId,
    projectId: row.projectId,
    workflowId: row.workflowId,
    taskId: row.taskId,
    actor: row.actor,
    data: row.data,
    correlationId: row.correlationId,
  };
}

export function toEnvelope(row: typeof events.$inferSelect): EventEnvelope {
  return {
    eventId: row.id,
    eventType: row.eventType as EventType,
    occurredAt: row.occurredAt.toISOString(),
    tenantId: row.tenantId,
    projectId: row.projectId,
    workflowId: row.workflowId,
    taskId: row.taskId,
    actor: row.actor as Actor,
    data: row.data,
    correlationId: row.correlationId,
  };
}
