import type { PlannedSubtask } from "./definitions.js";

/** Roles that only read; several can share a workspace safely. */
export const READ_ONLY_ROLES = new Set([
  "code-reviewer",
  "security-reviewer",
  "research-analyst",
  "software-architect",
  "project-director",
  "cost-analyst",
]);

/**
 * Groups tasks into waves by dependency depth. Inside a wave, tasks run in parallel unless more
 * than one of them writes to the shared workspace; writers then run one at a time.
 */
export function planWaves(tasks: PlannedSubtask[]): PlannedSubtask[][] {
  const depth = new Map<string, number>();
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const visit = (id: string, seen: Set<string>): number => {
    if (depth.has(id)) return depth.get(id)!;
    if (seen.has(id)) throw new Error("Plan has a dependency cycle");
    seen.add(id);
    const t = byId.get(id);
    const d = t && t.dependsOn.length ? Math.max(...t.dependsOn.map((x) => visit(x, seen))) + 1 : 0;
    depth.set(id, d);
    return d;
  };
  for (const t of tasks) visit(t.id, new Set());
  const waves: PlannedSubtask[][] = [];
  for (const t of tasks) (waves[depth.get(t.id)!] ??= []).push(t);
  return waves.filter(Boolean);
}

export function isWriter(role: string): boolean {
  return !READ_ONLY_ROLES.has(role);
}
