import { hostname } from "node:os";
import { newId } from "@forge/contracts";
import {
  alerts,
  and,
  costLedger,
  eq,
  gte,
  inArray,
  isNull,
  listTenantIds,
  lt,
  projects,
  recordEvent,
  sum,
  tasks,
  withTenant,
  workerHeartbeats,
  workflows,
  type Database,
} from "@forge/database";
import type { IntelligenceGateway } from "@forge/intelligence";
import type { Logger } from "@forge/observability";

export async function beat(
  db: Database,
  workerId: string,
  kind: string,
  info: Record<string, unknown>,
): Promise<void> {
  await db
    .insert(workerHeartbeats)
    .values({ workerId, kind, hostname: hostname(), info, lastSeenAt: new Date() })
    .onConflictDoUpdate({ target: workerHeartbeats.workerId, set: { lastSeenAt: new Date(), info } });
}

interface AlertSpec {
  projectId: string | null;
  kind: string;
  severity: "info" | "warning" | "critical";
  message: string;
  fingerprint: string;
  data: Record<string, unknown>;
}

/**
 * Evaluates alert conditions for every tenant: budget burn, approvals waiting too long, stuck work
 * and open provider circuits. An alert is raised once per fingerprint and resolved when the
 * condition clears.
 */
export async function evaluateAlerts(
  db: Database,
  intelligence: IntelligenceGateway | null,
  now = new Date(),
): Promise<{ raised: number; resolved: number }> {
  let raised = 0;
  let resolved = 0;
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const circuits = intelligence
    ? Object.entries(intelligence.circuitStates()).filter(([, s]) => s === "open")
    : [];
  for (const tenantId of await listTenantIds(db)) {
    await withTenant(db, { tenantId }, async (tx) => {
      const want: AlertSpec[] = [];
      const spend = await tx
        .select({
          projectId: projects.id,
          name: projects.name,
          budget: projects.monthlyBudgetUsd,
          spent: sum(costLedger.amountUsd),
        })
        .from(projects)
        .leftJoin(
          costLedger,
          and(eq(costLedger.projectId, projects.id), gte(costLedger.createdAt, monthStart)),
        )
        .where(isNull(projects.archivedAt))
        .groupBy(projects.id);
      for (const s of spend) {
        const spent = Number(s.spent ?? 0);
        const ratio = s.budget > 0 ? spent / s.budget : 0;
        if (ratio >= 0.8) {
          want.push({
            projectId: s.projectId,
            kind: "budget",
            severity: ratio >= 1 ? "critical" : "warning",
            message: `${s.name} has used ${Math.round(ratio * 100)}% of its monthly model budget ($${spent.toFixed(2)} of $${s.budget.toFixed(2)})`,
            fingerprint: `budget:${s.projectId}:${ratio >= 1 ? "100" : "80"}`,
            data: { spent, budget: s.budget },
          });
        }
      }
      const waiting = await tx
        .select({ id: workflows.id, projectId: workflows.projectId })
        .from(workflows)
        .where(
          and(
            eq(workflows.status, "waiting_for_human"),
            lt(workflows.updatedAt, new Date(now.getTime() - 24 * 3600_000)),
          ),
        );
      for (const w of waiting) {
        want.push({
          projectId: w.projectId,
          kind: "approval_wait",
          severity: "warning",
          message: `Workflow ${w.id} has waited more than 24 hours for a human decision`,
          fingerprint: `approval_wait:${w.id}`,
          data: { workflowId: w.id },
        });
      }
      const stuck = await tx
        .select({ id: tasks.id, projectId: tasks.projectId, title: tasks.title })
        .from(tasks)
        .where(
          and(
            inArray(tasks.status, ["running", "review"]),
            lt(tasks.updatedAt, new Date(now.getTime() - 2 * 3600_000)),
          ),
        );
      for (const t of stuck) {
        want.push({
          projectId: t.projectId,
          kind: "stuck_task",
          severity: "warning",
          message: `Task "${t.title}" has made no progress for 2 hours`,
          fingerprint: `stuck:${t.id}`,
          data: { taskId: t.id },
        });
      }
      for (const [provider] of circuits) {
        want.push({
          projectId: null,
          kind: "provider_circuit",
          severity: "critical",
          message: `Model provider ${provider} circuit is open; calls fail over or wait`,
          fingerprint: `circuit:${provider}`,
          data: { provider },
        });
      }

      const open = await tx.select().from(alerts).where(isNull(alerts.resolvedAt));
      const wanted = new Set(want.map((w) => w.fingerprint));
      for (const a of open) {
        // Circuit alerts are only resolved by a process that can see the circuit.
        if (!wanted.has(a.fingerprint) && (a.kind !== "provider_circuit" || intelligence)) {
          await tx.update(alerts).set({ resolvedAt: now }).where(eq(alerts.id, a.id));
          resolved++;
        }
      }
      const have = new Set(open.map((a) => a.fingerprint));
      for (const w of want) {
        if (have.has(w.fingerprint)) continue;
        const ins = await tx
          .insert(alerts)
          .values({ id: newId(), tenantId, ...w })
          .onConflictDoNothing()
          .returning({ id: alerts.id });
        if (ins[0]) {
          raised++;
          await recordEvent(tx, tenantId, {
            eventType: "alert.raised",
            actor: { type: "system", id: "alert-evaluator" },
            projectId: w.projectId,
            data: { kind: w.kind, severity: w.severity, message: w.message },
          });
        }
      }
    });
  }
  return { raised, resolved };
}

export function startMonitors(
  db: Database,
  intelligence: IntelligenceGateway,
  workerId: string,
  log: Logger,
  info: Record<string, unknown>,
): () => void {
  const hb = setInterval(
    () =>
      void beat(db, workerId, "worker", info).catch((e: unknown) => log.warn({ err: e }, "heartbeat failed")),
    30_000,
  );
  const al = setInterval(
    () =>
      void evaluateAlerts(db, intelligence).catch((e: unknown) =>
        log.warn({ err: e }, "alert evaluation failed"),
      ),
    60_000,
  );
  void beat(db, workerId, "worker", info).catch(() => undefined);
  return () => {
    clearInterval(hb);
    clearInterval(al);
  };
}
