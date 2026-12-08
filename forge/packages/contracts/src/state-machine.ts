import { type TaskStatus } from "./enums.js";

/** Allowed task transitions. Anything else is a programming error and is refused. */
const TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  draft: ["ready", "cancelled"],
  ready: ["queued", "cancelled"],
  queued: ["running", "blocked", "cancelled"],
  running: [
    "waiting_for_tool",
    "waiting_for_human",
    "blocked",
    "review",
    "completed",
    "failed",
    "cancelled",
    "queued",
  ],
  waiting_for_tool: ["running", "blocked", "failed", "cancelled"],
  waiting_for_human: ["running", "queued", "review", "completed", "failed", "cancelled"],
  blocked: ["queued", "running", "failed", "cancelled"],
  review: ["running", "queued", "waiting_for_human", "completed", "failed", "cancelled"],
  completed: [],
  failed: ["queued"],
  cancelled: [],
};

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return from === to || TRANSITIONS[from].includes(to);
}

export class InvalidTransitionError extends Error {
  constructor(
    readonly from: TaskStatus,
    readonly to: TaskStatus,
  ) {
    super(`Task cannot move from ${from} to ${to}`);
  }
}

export function assertTransition(from: TaskStatus, to: TaskStatus): void {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}
