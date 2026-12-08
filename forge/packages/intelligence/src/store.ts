import {
  and,
  budgetReservations,
  costLedger,
  desc,
  eq,
  gte,
  lte,
  modelPrices,
  modelRequests,
  pricingVersions,
  projects,
  recordEvent,
  routingPolicies,
  semanticCacheEntries,
  sql,
  tasks,
  tenants,
  withTenant,
  workflows,
  type Database,
} from "@forge/database";
import { newId, type Actor, type WorkloadClass } from "@forge/contracts";
import { BudgetExceededError } from "./errors.js";
import { DEFAULT_PRICING, type PricingSnapshot } from "./pricing.js";
import type { RoutingPolicy } from "./router.js";
import { toVectorLiteral } from "./embeddings.js";

export interface BudgetScope {
  tenantId: string;
  projectId: string;
  workflowId?: string;
  taskId?: string;
  agentId?: string;
}

export interface ReservationResult {
  /** Soft thresholds crossed by this reservation, for alerting. Hard limits throw instead. */
  warnings: Array<{ scope: string; usedPct: number }>;
}

export interface ModelRequestRecord {
  id: string;
  tenantId: string;
  projectId: string;
  workflowId?: string;
  taskId?: string;
  agentId?: string;
  agentVersion?: number;
  promptVersion?: string;
  purpose: string;
  workloadClass: WorkloadClass;
  provider: string;
  model: string;
  routeId: string;
  escalationLevel: number;
  status: "completed" | "failed";
  errorCode?: string;
  cacheHit: boolean;
  cacheType?: string;
  similarity?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number | null;
  estimatedCostUsd: number | null;
  savedUsd: number;
  pricingVersion: string | null;
  latencyMs: number;
  attempts: number;
}

function monthStart(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Postgres-backed state for the gateway: policies, prices, budgets, usage records and the semantic cache. */
export class GatewayStore {
  private policyCache = new Map<string, { at: number; policies: RoutingPolicy[] }>();
  private pricing: { at: number; snapshot: PricingSnapshot } | null = null;

  constructor(
    private readonly db: Database,
    private readonly cacheMs = 30_000,
  ) {}

  async routingPolicies(tenantId: string): Promise<RoutingPolicy[]> {
    const hit = this.policyCache.get(tenantId);
    if (hit && Date.now() - hit.at < this.cacheMs) return hit.policies;
    const now = new Date();
    const rows = await withTenant(this.db, { tenantId }, (tx) =>
      tx
        .select()
        .from(routingPolicies)
        .where(
          and(
            lte(routingPolicies.effectiveFrom, now),
            sql`(${routingPolicies.effectiveTo} IS NULL OR ${routingPolicies.effectiveTo} > now())`,
          ),
        )
        .orderBy(desc(routingPolicies.effectiveFrom)),
    );
    const policies: RoutingPolicy[] = rows.map((r) => ({
      id: r.id,
      name: r.name,
      workloadClass: r.workloadClass as WorkloadClass,
      tiers: r.tiers,
      fallbacks: r.fallbacks,
      effectiveFrom: r.effectiveFrom,
    }));
    this.policyCache.set(tenantId, { at: Date.now(), policies });
    return policies;
  }

  invalidatePolicies(tenantId?: string): void {
    if (tenantId) this.policyCache.delete(tenantId);
    else this.policyCache.clear();
  }

  async currentPricing(): Promise<PricingSnapshot> {
    if (this.pricing && Date.now() - this.pricing.at < this.cacheMs) return this.pricing.snapshot;
    const [version] = await this.db
      .select()
      .from(pricingVersions)
      .where(lte(pricingVersions.effectiveFrom, new Date()))
      .orderBy(desc(pricingVersions.effectiveFrom))
      .limit(1);
    let snapshot: PricingSnapshot = DEFAULT_PRICING;
    if (version) {
      const prices = await this.db
        .select()
        .from(modelPrices)
        .where(eq(modelPrices.pricingVersionId, version.id));
      snapshot = { version: version.version, prices };
    }
    this.pricing = { at: Date.now(), snapshot };
    return snapshot;
  }

  /**
   * Holds the estimated cost against every budget the call counts toward, in one transaction under
   * a per-project lock, so parallel agents cannot together overspend a parent budget.
   */
  async reserve(scope: BudgetScope, requestId: string, amountUsd: number): Promise<ReservationResult> {
    return withTenant(this.db, { tenantId: scope.tenantId }, async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${`budget:${scope.tenantId}:${scope.projectId}`}))`,
      );
      const warnings: ReservationResult["warnings"] = [];
      const since = monthStart();
      const check = (
        name: "task" | "workflow" | "project" | "tenant",
        limit: number,
        committed: number,
        soft = 80,
      ) => {
        if (committed + amountUsd > limit) throw new BudgetExceededError(name, limit, committed, amountUsd);
        const pct = ((committed + amountUsd) / limit) * 100;
        if (limit > 0 && pct >= soft && (committed / limit) * 100 < soft)
          warnings.push({ scope: name, usedPct: Math.round(pct) });
      };
      const held = async (cond: ReturnType<typeof eq>) => {
        const [r] = await tx
          .select({ v: sql<number>`coalesce(sum(${budgetReservations.amountUsd}), 0)` })
          .from(budgetReservations)
          .where(and(eq(budgetReservations.status, "held"), cond));
        return Number(r?.v ?? 0);
      };
      const spent = async (cond: ReturnType<typeof eq>, from?: Date) => {
        const [r] = await tx
          .select({ v: sql<number>`coalesce(sum(${costLedger.amountUsd}), 0)` })
          .from(costLedger)
          .where(and(cond, from ? gte(costLedger.createdAt, from) : sql`true`));
        return Number(r?.v ?? 0);
      };
      if (scope.taskId) {
        const [task] = await tx
          .select({ budget: tasks.budget })
          .from(tasks)
          .where(eq(tasks.id, scope.taskId));
        if (task) {
          check(
            "task",
            task.budget.maxUsd,
            (await spent(eq(costLedger.taskId, scope.taskId))) +
              (await held(eq(budgetReservations.taskId, scope.taskId))),
          );
        }
      }
      if (scope.workflowId) {
        const [wf] = await tx
          .select({ budget: workflows.budgetUsd })
          .from(workflows)
          .where(eq(workflows.id, scope.workflowId));
        if (wf) {
          check(
            "workflow",
            wf.budget,
            (await spent(eq(costLedger.workflowId, scope.workflowId))) +
              (await held(eq(budgetReservations.workflowId, scope.workflowId))),
          );
        }
      }
      const [project] = await tx
        .select({ budget: projects.monthlyBudgetUsd })
        .from(projects)
        .where(eq(projects.id, scope.projectId));
      if (project) {
        check(
          "project",
          project.budget,
          (await spent(eq(costLedger.projectId, scope.projectId), since)) +
            (await held(eq(budgetReservations.projectId, scope.projectId))),
        );
      }
      const [tenant] = await tx
        .select({ budget: tenants.monthlyBudgetUsd, soft: tenants.softThresholdPct })
        .from(tenants)
        .where(eq(tenants.id, scope.tenantId));
      if (tenant) {
        check(
          "tenant",
          tenant.budget,
          (await spent(eq(costLedger.tenantId, scope.tenantId), since)) +
            (await held(eq(budgetReservations.tenantId, scope.tenantId))),
          tenant.soft,
        );
      }
      await tx.insert(budgetReservations).values({
        id: newId(),
        tenantId: scope.tenantId,
        projectId: scope.projectId,
        workflowId: scope.workflowId ?? null,
        taskId: scope.taskId ?? null,
        requestId,
        amountUsd,
      });
      return { warnings };
    });
  }

  /** Releases the hold and records the actual cost as an immutable ledger entry. */
  async settle(
    scope: BudgetScope,
    requestId: string,
    actualUsd: number | null,
    modelRequestId: string,
  ): Promise<void> {
    await withTenant(this.db, { tenantId: scope.tenantId }, async (tx) => {
      await tx
        .update(budgetReservations)
        .set({ status: actualUsd === null ? "released" : "settled", settledAt: new Date() })
        .where(eq(budgetReservations.requestId, requestId));
      if (actualUsd === null || actualUsd === 0) return;
      await tx.insert(costLedger).values({
        id: newId(),
        tenantId: scope.tenantId,
        projectId: scope.projectId,
        workflowId: scope.workflowId ?? null,
        taskId: scope.taskId ?? null,
        agentId: scope.agentId ?? null,
        modelRequestId,
        kind: "usage",
        amountUsd: actualUsd,
      });
      if (scope.taskId) {
        await tx
          .update(tasks)
          .set({ spentUsd: sql`${tasks.spentUsd} + ${actualUsd}` })
          .where(eq(tasks.id, scope.taskId));
      }
      if (scope.workflowId) {
        await tx
          .update(workflows)
          .set({ spentUsd: sql`${workflows.spentUsd} + ${actualUsd}` })
          .where(eq(workflows.id, scope.workflowId));
      }
    });
  }

  async release(tenantId: string, requestId: string): Promise<void> {
    await withTenant(this.db, { tenantId }, (tx) =>
      tx
        .update(budgetReservations)
        .set({ status: "released", settledAt: new Date() })
        .where(and(eq(budgetReservations.requestId, requestId), eq(budgetReservations.status, "held"))),
    );
  }

  async recordRequest(r: ModelRequestRecord, actor: Actor): Promise<void> {
    await withTenant(this.db, { tenantId: r.tenantId }, async (tx) => {
      await tx.insert(modelRequests).values({
        id: r.id,
        tenantId: r.tenantId,
        projectId: r.projectId,
        workflowId: r.workflowId ?? null,
        taskId: r.taskId ?? null,
        agentId: r.agentId ?? null,
        agentVersion: r.agentVersion ?? null,
        promptVersion: r.promptVersion ?? null,
        purpose: r.purpose,
        workloadClass: r.workloadClass,
        provider: r.provider,
        model: r.model,
        routeId: r.routeId,
        escalationLevel: r.escalationLevel,
        status: r.status,
        errorCode: r.errorCode ?? null,
        cacheHit: r.cacheHit,
        cacheType: r.cacheType ?? null,
        similarity: r.similarity ?? null,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        cacheReadTokens: r.cacheReadTokens,
        cacheWriteTokens: r.cacheWriteTokens,
        costUsd: r.costUsd,
        estimatedCostUsd: r.estimatedCostUsd,
        savedUsd: r.savedUsd,
        pricingVersion: r.pricingVersion,
        latencyMs: r.latencyMs,
        attempts: r.attempts,
      });
      await recordEvent(tx, r.tenantId, {
        eventType:
          r.status === "failed"
            ? "model.request.failed"
            : r.cacheHit
              ? "model.cache.hit"
              : "model.request.completed",
        actor,
        projectId: r.projectId,
        workflowId: r.workflowId ?? null,
        taskId: r.taskId ?? null,
        data: {
          requestId: r.id,
          provider: r.provider,
          model: r.model,
          purpose: r.purpose,
          cacheType: r.cacheType ?? null,
          costUsd: r.costUsd,
          savedUsd: r.savedUsd,
          inputTokens: r.inputTokens,
          outputTokens: r.outputTokens,
          errorCode: r.errorCode ?? null,
        },
      });
    });
  }

  async recordBudgetExceeded(scope: BudgetScope, err: BudgetExceededError, actor: Actor): Promise<void> {
    await withTenant(this.db, { tenantId: scope.tenantId }, (tx) =>
      recordEvent(tx, scope.tenantId, {
        eventType: "model.budget.exceeded",
        actor,
        projectId: scope.projectId,
        workflowId: scope.workflowId ?? null,
        taskId: scope.taskId ?? null,
        data: {
          scope: err.scope,
          limitUsd: err.limitUsd,
          committedUsd: err.committedUsd,
          requestedUsd: err.requestedUsd,
        },
      }),
    );
  }

  async semanticLookup(
    tenantId: string,
    projectId: string,
    scopeKey: string,
    embedding: number[],
    threshold: number,
  ): Promise<{ id: string; response: Record<string, unknown>; similarity: number; createdAt: Date } | null> {
    const vec = toVectorLiteral(embedding);
    const rows = await withTenant(this.db, { tenantId }, (tx) =>
      tx
        .select({
          id: semanticCacheEntries.id,
          response: semanticCacheEntries.response,
          createdAt: semanticCacheEntries.createdAt,
          similarity: sql<number>`1 - (${semanticCacheEntries.embedding} <=> ${vec}::vector)`,
        })
        .from(semanticCacheEntries)
        .where(
          and(
            eq(semanticCacheEntries.projectId, projectId),
            eq(semanticCacheEntries.scopeKey, scopeKey),
            eq(semanticCacheEntries.validated, true),
            sql`${semanticCacheEntries.invalidatedAt} IS NULL`,
            sql`${semanticCacheEntries.expiresAt} > now()`,
          ),
        )
        .orderBy(sql`${semanticCacheEntries.embedding} <=> ${vec}::vector`)
        .limit(1),
    );
    const best = rows[0];
    if (!best || Number(best.similarity) < threshold) return null;
    await withTenant(this.db, { tenantId }, (tx) =>
      tx
        .update(semanticCacheEntries)
        .set({ hits: sql`${semanticCacheEntries.hits} + 1` })
        .where(eq(semanticCacheEntries.id, best.id)),
    );
    return { ...best, similarity: Number(best.similarity) };
  }

  async semanticStore(input: {
    tenantId: string;
    projectId: string;
    scopeKey: string;
    purpose: string;
    queryText: string;
    embedding: number[];
    response: Record<string, unknown>;
    sourceRequestId: string;
    ttlSeconds: number;
  }): Promise<void> {
    await withTenant(this.db, { tenantId: input.tenantId }, (tx) =>
      tx.insert(semanticCacheEntries).values({
        id: newId(),
        tenantId: input.tenantId,
        projectId: input.projectId,
        scopeKey: input.scopeKey,
        purpose: input.purpose,
        queryText: input.queryText.slice(0, 4000),
        embedding: input.embedding,
        response: input.response,
        sourceRequestId: input.sourceRequestId,
        expiresAt: new Date(Date.now() + input.ttlSeconds * 1000),
      }),
    );
  }

  /** Semantic entries are only served after the response they hold passed downstream validation. */
  async markValidated(tenantId: string, sourceRequestId: string, valid: boolean): Promise<void> {
    await withTenant(this.db, { tenantId }, (tx) =>
      tx
        .update(semanticCacheEntries)
        .set(
          valid
            ? { validated: true }
            : { invalidatedAt: new Date(), invalidationReason: "failed downstream validation" },
        )
        .where(eq(semanticCacheEntries.sourceRequestId, sourceRequestId)),
    );
  }

  async invalidateSemantic(tenantId: string, projectId: string, reason: string): Promise<number> {
    const rows = await withTenant(this.db, { tenantId }, (tx) =>
      tx
        .update(semanticCacheEntries)
        .set({ invalidatedAt: new Date(), invalidationReason: reason })
        .where(
          and(
            eq(semanticCacheEntries.projectId, projectId),
            sql`${semanticCacheEntries.invalidatedAt} IS NULL`,
          ),
        )
        .returning({ id: semanticCacheEntries.id }),
    );
    return rows.length;
  }
}
