import { humanise } from "./format";

export function eventTone(type: string): string {
  if (/failed|rejected|denied|blocked/.test(type)) return "critical";
  if (/requested|waiting|budget|alert/.test(type)) return "warning";
  if (/completed|granted|opened|validated|passed/.test(type)) return "good";
  return "info";
}

export function describeEvent(e: {
  eventType: string;
  actor: { name?: string; type: string };
  data: Record<string, unknown>;
}): string {
  const d = e.data;
  const who = e.actor.name ?? e.actor.type;
  const s = (k: string) => (typeof d[k] === "string" ? (d[k] as string) : "");
  switch (e.eventType) {
    case "task.created":
      return `${who} created "${s("title")}"`;
    case "task.status.changed":
      return s("control")
        ? `${who} ${({ pause: "paused", resume: "resumed", cancel: "cancelled" } as Record<string, string>)[s("control")] ?? s("control")} the workflow`
        : `Status ${humanise(s("from"))} to ${humanise(s("to"))}${s("reason") ? `: ${s("reason")}` : ""}`;
    case "agent.started":
      return `${who} started work`;
    case "agent.stopped":
      return `${who} stopped: ${s("outcome") || s("status")}`;
    case "tool.invoked":
      return `${who} used ${s("tool")}${d.cached ? " (cached)" : ""}`;
    case "approval.requested":
      return `${who} asked for approval: ${s("summary") || s("action")}`;
    case "approval.granted":
      return `${who} granted ${s("action")}`;
    case "approval.rejected":
      return `${who} rejected ${s("action")}`;
    case "test.run.completed":
      return `Tests ${s("status")}: ${d.passed ?? 0} passed, ${d.failed ?? 0} failed`;
    case "pull_request.opened":
      return `Pull request ${s("status") === "local" ? "branch prepared" : "opened"}: ${s("branch")}`;
    case "model.request.completed":
      return `${s("model")} ${d.cacheHit ? "served from cache" : "answered"}`;
    case "review.completed":
      return `${who} review verdict: ${s("verdict")}`;
    case "workflow.completed":
      return `Workflow ${s("status")}: ${s("reason")}`;
    case "workflow.waiting_for_human":
      return "Waiting for a human decision";
    case "task.completed":
      return s("summary") || "Task completed";
    case "sandbox.created":
      return `Sandbox created on ${s("branch")} (network ${s("network")})`;
    case "memory.recorded":
      return `Memory recorded: ${s("title")}`;
    case "defect.detected":
      return `Defect recorded (${s("severity")})`;
    default:
      return `${who}: ${humanise(e.eventType)}`;
  }
}
