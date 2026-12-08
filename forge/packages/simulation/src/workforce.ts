import { z } from "zod";
import { createRng, lognormalFromP50P90, normal, summarise } from "./random.js";

export const Estimate = z.object({ p50: z.number().nonnegative(), p90: z.number().nonnegative() });

export const SimTask = z.object({
  id: z.string(),
  /** Display name only; the simulation keys on id. */
  title: z.string().max(200).optional(),
  role: z.string(),
  dependsOn: z.array(z.string()).default([]),
  durationMinutes: Estimate,
  costUsd: z.object({ mean: z.number().nonnegative(), sd: z.number().nonnegative().default(0) }),
  /** Probability an attempt fails outright and is retried. */
  failureRate: z.number().min(0).max(1).default(0.05),
  /** Probability review sends the work back for another pass at half the original effort. */
  reworkRate: z.number().min(0).max(1).default(0.1),
  maxAttempts: z.number().int().min(1).max(10).default(3),
  approvalRequired: z.boolean().default(false),
});
export type SimTask = z.infer<typeof SimTask>;

export const WorkforceScenario = z.object({
  name: z.string().default("scenario"),
  seed: z.number().int().default(1),
  iterations: z.number().int().min(1).max(20_000).default(1000),
  roles: z.array(z.object({ role: z.string(), concurrency: z.number().int().min(1).max(100) })),
  tasks: z.array(SimTask).min(1).max(500),
  humanApprovalMinutes: Estimate.default({ p50: 60, p90: 480 }),
  budgetUsd: z.number().positive().optional(),
  deadlineMinutes: z.number().positive().optional(),
});
export type WorkforceScenario = z.infer<typeof WorkforceScenario>;
export type WorkforceScenarioInput = z.input<typeof WorkforceScenario>;

export interface WorkforceResult {
  scenario: string;
  seed: number;
  iterations: number;
  successRate: number;
  durationMinutes: ReturnType<typeof summarise>;
  costUsd: ReturnType<typeof summarise>;
  probabilityWithinBudget: number | null;
  probabilityWithinDeadline: number | null;
  roleUtilisation: Record<string, number>;
  queueWaitMinutes: Record<string, number>;
  criticalPathFrequency: Record<string, number>;
  bottleneckRole: string | null;
  approvalWaitShare: number;
}

function topoOrder(tasks: SimTask[]): string[] {
  const ids = new Set(tasks.map((t) => t.id));
  for (const t of tasks)
    for (const d of t.dependsOn)
      if (!ids.has(d)) throw new Error(`Task ${t.id} depends on unknown task ${d}`);
  const indeg = new Map(tasks.map((t) => [t.id, t.dependsOn.length]));
  const order: string[] = [];
  const queue = tasks.filter((t) => t.dependsOn.length === 0).map((t) => t.id);
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const t of tasks)
      if (t.dependsOn.includes(id)) {
        indeg.set(t.id, indeg.get(t.id)! - 1);
        if (indeg.get(t.id) === 0) queue.push(t.id);
      }
  }
  if (order.length !== tasks.length) throw new Error("Task graph has a cycle");
  return order;
}

/**
 * Monte Carlo simulation of a plan executed by a workforce with limited concurrency per role.
 * Each iteration schedules tasks as their dependencies finish, samples durations, failures, rework
 * and approval waits, and records which chain of tasks set the finish time.
 */
export function simulateWorkforce(input: WorkforceScenarioInput): WorkforceResult {
  const sc = WorkforceScenario.parse(input);
  const order = topoOrder(sc.tasks);
  const byId = new Map(sc.tasks.map((t) => [t.id, t]));
  const capacity = new Map(sc.roles.map((r) => [r.role, r.concurrency]));
  for (const t of sc.tasks) if (!capacity.has(t.role)) capacity.set(t.role, 1);
  const rng = createRng(sc.seed);

  const durations: number[] = [];
  const costs: number[] = [];
  let successes = 0;
  let withinBudget = 0;
  let withinDeadline = 0;
  const busy = new Map<string, number>();
  const wait = new Map<string, { total: number; n: number }>();
  const critical = new Map<string, number>();
  let approvalWait = 0;
  let totalSpan = 0;

  for (let it = 0; it < sc.iterations; it++) {
    // Per-role worker availability times.
    const workers = new Map<string, number[]>(
      [...capacity].map(([r, c]) => [r, Array.from({ length: c }, () => 0)]),
    );
    const finish = new Map<string, number>();
    const pred = new Map<string, string | null>();
    let cost = 0;
    let failed = false;

    for (const id of order) {
      const t = byId.get(id)!;
      let ready = 0;
      let from: string | null = null;
      for (const d of t.dependsOn)
        if (finish.get(d)! >= ready) {
          ready = finish.get(d)!;
          from = d;
        }
      let work = 0;
      let attempts = 0;
      let ok = false;
      while (attempts < t.maxAttempts) {
        attempts++;
        const d = lognormalFromP50P90(rng, t.durationMinutes.p50, t.durationMinutes.p90);
        work += d;
        cost += Math.max(0, t.costUsd.mean + t.costUsd.sd * normal(rng));
        if (rng() < t.failureRate) continue;
        if (rng() < t.reworkRate) {
          work += d * 0.5;
          cost += t.costUsd.mean * 0.5;
        }
        ok = true;
        break;
      }
      const pool = workers.get(t.role)!;
      let slot = 0;
      for (let i = 1; i < pool.length; i++) if (pool[i]! < pool[slot]!) slot = i;
      const start = Math.max(ready, pool[slot]!);
      const w = wait.get(t.role) ?? { total: 0, n: 0 };
      w.total += start - ready;
      w.n++;
      wait.set(t.role, w);
      let end = start + work;
      pool[slot] = end;
      busy.set(t.role, (busy.get(t.role) ?? 0) + work);
      if (t.approvalRequired) {
        const a = lognormalFromP50P90(rng, sc.humanApprovalMinutes.p50, sc.humanApprovalMinutes.p90);
        end += a;
        approvalWait += a;
      }
      finish.set(id, end);
      pred.set(id, from);
      if (!ok) {
        failed = true;
        break;
      }
    }
    const span = Math.max(...finish.values());
    totalSpan += span;
    durations.push(span);
    costs.push(cost);
    if (!failed) successes++;
    if (sc.budgetUsd !== undefined && cost <= sc.budgetUsd) withinBudget++;
    if (sc.deadlineMinutes !== undefined && !failed && span <= sc.deadlineMinutes) withinDeadline++;
    // Walk back from the last-finishing task to find the critical chain.
    let last = [...finish].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    while (last) {
      critical.set(last, (critical.get(last) ?? 0) + 1);
      last = pred.get(last) ?? null;
    }
  }

  const utilisation: Record<string, number> = {};
  for (const [role, c] of capacity)
    utilisation[role] = Math.round(((busy.get(role) ?? 0) / Math.max(1, totalSpan * c)) * 1000) / 1000;
  const queue: Record<string, number> = {};
  for (const [role, w] of wait) queue[role] = Math.round((w.total / Math.max(1, w.n)) * 10) / 10;
  const bottleneck = Object.entries(queue).sort((a, b) => b[1] - a[1])[0];
  return {
    scenario: sc.name,
    seed: sc.seed,
    iterations: sc.iterations,
    successRate: successes / sc.iterations,
    durationMinutes: summarise(durations),
    costUsd: summarise(costs),
    probabilityWithinBudget: sc.budgetUsd !== undefined ? withinBudget / sc.iterations : null,
    probabilityWithinDeadline: sc.deadlineMinutes !== undefined ? withinDeadline / sc.iterations : null,
    roleUtilisation: utilisation,
    queueWaitMinutes: queue,
    criticalPathFrequency: Object.fromEntries(
      [...critical].map(([k, v]) => [k, Math.round((v / sc.iterations) * 1000) / 1000]),
    ),
    bottleneckRole: bottleneck && bottleneck[1] > 0 ? bottleneck[0] : null,
    approvalWaitShare: totalSpan > 0 ? Math.round((approvalWait / totalSpan) * 1000) / 1000 : 0,
  };
}
