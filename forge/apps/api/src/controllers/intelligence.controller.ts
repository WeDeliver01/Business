import { Body, Controller, Get, Inject, Param, Post, Query } from "@nestjs/common";
import { z } from "zod";
import { newId, RoutingPolicyInput } from "@forge/contracts";
import {
  agents,
  and,
  costLedger,
  count,
  desc,
  eq,
  gte,
  improvementProposals,
  inArray,
  isNull,
  lt,
  modelRequests,
  projects,
  recordEvent,
  routingPolicies,
  sql,
  sum,
  tasks,
  workflows,
} from "@forge/database";
import { estimatePolicy, type TierStats } from "@forge/simulation";
import { CurrentUser, MinRole, type AuthUser } from "../auth/auth.js";
import { accessibleProjectIds, assertProjectAccess, page, pageParams, parse, tx } from "../common/http.js";
import { CTX, type ApiContext } from "../context.js";

const num = (v: unknown) => Number(v ?? 0);

@Controller("intelligence")
export class IntelligenceController {
  constructor(@Inject(CTX) private readonly ctx: ApiContext) {}

  /**
   * The cost dashboard. Cost per successful task is the headline: spend on work that was delivered,
   * divided by deliveries, with spend on failed or cancelled work shown separately as waste.
   */
  @Get("summary")
  @MinRole("engineer")
  async summary(@CurrentUser() user: AuthUser, @Query() q: { days?: string; projectId?: string }) {
    const days = Math.min(Math.max(Number(q.days ?? 30) || 30, 1), 365);
    const since = new Date(Date.now() - days * 86_400_000);
    return tx(this.ctx, user, async (t) => {
      if (q.projectId) await assertProjectAccess(t, user, q.projectId);
      const scope = and(
        gte(modelRequests.createdAt, since),
        q.projectId ? eq(modelRequests.projectId, q.projectId) : undefined,
      );
      const metrics = {
        requests: count(),
        costUsd: sum(modelRequests.costUsd),
        savedUsd: sum(modelRequests.savedUsd),
        inputTokens: sum(modelRequests.inputTokens),
        outputTokens: sum(modelRequests.outputTokens),
        cacheReadTokens: sum(modelRequests.cacheReadTokens),
        cacheHits: sql<number>`count(*) filter (where ${modelRequests.cacheHit})`,
        exactHits: sql<number>`count(*) filter (where ${modelRequests.cacheType} = 'exact')`,
        semanticHits: sql<number>`count(*) filter (where ${modelRequests.cacheType} = 'semantic')`,
        failures: sql<number>`count(*) filter (where ${modelRequests.status} = 'failed')`,
        escalations: sql<number>`count(*) filter (where ${modelRequests.escalationLevel} > 0)`,
        unpriced: sql<number>`count(*) filter (where ${modelRequests.costUsd} is null and not ${modelRequests.cacheHit})`,
        avgLatencyMs: sql<number>`coalesce(avg(${modelRequests.latencyMs}), 0)`,
      };
      const [totals] = await t.select(metrics).from(modelRequests).where(scope);
      const byModel = await t
        .select({ provider: modelRequests.provider, model: modelRequests.model, ...metrics })
        .from(modelRequests)
        .where(scope)
        .groupBy(modelRequests.provider, modelRequests.model)
        .orderBy(desc(sum(modelRequests.costUsd)));
      const byWorkload = await t
        .select({ workloadClass: modelRequests.workloadClass, ...metrics })
        .from(modelRequests)
        .where(scope)
        .groupBy(modelRequests.workloadClass);
      const byAgent = await t
        .select({ agentId: modelRequests.agentId, agentName: agents.name, ...metrics })
        .from(modelRequests)
        .leftJoin(agents, eq(agents.id, modelRequests.agentId))
        .where(scope)
        .groupBy(modelRequests.agentId, agents.name)
        .orderBy(desc(sum(modelRequests.costUsd)));
      const byProject = await t
        .select({
          projectId: modelRequests.projectId,
          projectName: projects.name,
          budget: projects.monthlyBudgetUsd,
          ...metrics,
        })
        .from(modelRequests)
        .leftJoin(projects, eq(projects.id, modelRequests.projectId))
        .where(scope)
        .groupBy(modelRequests.projectId, projects.name, projects.monthlyBudgetUsd);
      const byDay = await t
        .select({
          day: sql<string>`to_char(date_trunc('day', ${modelRequests.createdAt}), 'YYYY-MM-DD')`,
          costUsd: sum(modelRequests.costUsd),
          requests: count(),
          cacheHits: metrics.cacheHits,
        })
        .from(modelRequests)
        .where(scope)
        .groupBy(sql`1`)
        .orderBy(sql`1`);

      // Outcomes: spend on delivered work versus spend on work that did not deliver.
      const closed = await t
        .select({ id: workflows.id, status: workflows.status })
        .from(workflows)
        .where(
          and(
            gte(workflows.createdAt, since),
            inArray(workflows.status, ["completed", "failed", "cancelled", "rejected"]),
            q.projectId ? eq(workflows.projectId, q.projectId) : undefined,
          ),
        );
      const ids = closed.map((w) => w.id);
      const spendByWf = ids.length
        ? await t
            .select({ workflowId: costLedger.workflowId, total: sum(costLedger.amountUsd) })
            .from(costLedger)
            .where(inArray(costLedger.workflowId, ids))
            .groupBy(costLedger.workflowId)
        : [];
      const spendOf = (id: string) => num(spendByWf.find((s) => s.workflowId === id)?.total);
      const delivered = closed.filter((w) => w.status === "completed");
      const deliveredSpend = delivered.reduce((s, w) => s + spendOf(w.id), 0);
      const wastedSpend = closed
        .filter((w) => w.status !== "completed")
        .reduce((s, w) => s + spendOf(w.id), 0);
      const [completedTasks] = await t
        .select({ n: count() })
        .from(tasks)
        .where(
          and(
            eq(tasks.status, "completed"),
            gte(tasks.updatedAt, since),
            q.projectId ? eq(tasks.projectId, q.projectId) : undefined,
          ),
        );

      const n = (r: Record<string, unknown>) =>
        Object.fromEntries(
          Object.entries(r).map(([k, v]) => [
            k,
            typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) && !["day"].includes(k) ? Number(v) : v,
          ]),
        );
      const tot = n(totals ?? {});
      return {
        windowDays: days,
        providerMode: this.ctx.providerMode,
        totals: {
          ...tot,
          cacheHitRate: num(tot.requests) ? num(tot.cacheHits) / num(tot.requests) : 0,
          escalationRate: num(tot.requests) ? num(tot.escalations) / num(tot.requests) : 0,
        },
        outcomes: {
          workflowsDelivered: delivered.length,
          workflowsNotDelivered: closed.length - delivered.length,
          deliveredSpendUsd: deliveredSpend,
          wastedSpendUsd: wastedSpend,
          costPerSuccessfulWorkflowUsd: delivered.length ? deliveredSpend / delivered.length : null,
          tasksCompleted: num(completedTasks?.n),
          costPerCompletedTaskUsd: num(completedTasks?.n)
            ? (deliveredSpend + wastedSpend) / num(completedTasks?.n)
            : null,
        },
        byModel: byModel.map(n),
        byWorkload: byWorkload.map(n),
        byAgent: byAgent.map(n),
        byProject: byProject.map(n),
        byDay: byDay.map(n),
      };
    });
  }

  @Get("requests")
  @MinRole("engineer")
  async requests(
    @CurrentUser() user: AuthUser,
    @Query() q: { projectId?: string; taskId?: string; limit?: string; cursor?: string },
  ) {
    const { limit, cursor } = pageParams(q);
    return tx(this.ctx, user, async (t) => {
      if (q.projectId) await assertProjectAccess(t, user, q.projectId);
      const allowed = await accessibleProjectIds(t, user);
      const rows = await t
        .select()
        .from(modelRequests)
        .where(
          and(
            q.projectId
              ? eq(modelRequests.projectId, q.projectId)
              : allowed
                ? inArray(modelRequests.projectId, allowed.length ? allowed : ["-"])
                : undefined,
            q.taskId ? eq(modelRequests.taskId, q.taskId) : undefined,
            cursor ? lt(modelRequests.id, cursor) : undefined,
          ),
        )
        .orderBy(desc(modelRequests.id))
        .limit(limit + 1);
      return page(rows, limit);
    });
  }

  @Get("routing-policies")
  async policies(@CurrentUser() user: AuthUser) {
    return tx(this.ctx, user, (t) =>
      t
        .select()
        .from(routingPolicies)
        .orderBy(routingPolicies.workloadClass, desc(routingPolicies.effectiveFrom)),
    );
  }

  /** A routing change is a new policy version; the previous one is closed, never edited. */
  @Post("routing-policies")
  @MinRole("admin")
  async createPolicy(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const input = parse(RoutingPolicyInput, body);
    const row = await tx(this.ctx, user, async (t) => {
      const from = input.effectiveFrom ? new Date(input.effectiveFrom) : new Date();
      await t
        .update(routingPolicies)
        .set({ effectiveTo: from })
        .where(
          and(eq(routingPolicies.workloadClass, input.workloadClass), isNull(routingPolicies.effectiveTo)),
        );
      const [r] = await t
        .insert(routingPolicies)
        .values({
          id: newId(),
          tenantId: user.tenantId,
          name: input.name,
          workloadClass: input.workloadClass,
          tiers: input.tiers,
          fallbacks: input.fallbacks,
          effectiveFrom: from,
          evaluationScore: input.evaluationScore ?? null,
          createdBy: user.id,
        })
        .returning();
      await recordEvent(t, user.tenantId, {
        eventType: "project.updated",
        actor: { type: "user", id: user.id, name: user.name },
        data: { change: "routing.policy", workloadClass: input.workloadClass, tiers: input.tiers },
      });
      return r;
    });
    this.ctx.intelligence?.routingChanged(user.tenantId);
    return row;
  }

  @Get("providers")
  async providers() {
    return {
      providerMode: this.ctx.providerMode,
      providers: this.ctx.intelligence ? await this.ctx.intelligence.health() : [],
    };
  }

  @Post("cache/invalidate")
  @MinRole("engineer")
  async invalidate(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const { projectId, reason } = parse(
      z.object({ projectId: z.string(), reason: z.string().min(3).max(500) }),
      body,
    );
    await tx(this.ctx, user, (t) => assertProjectAccess(t, user, projectId, "engineer"));
    if (!this.ctx.intelligence) return { exact: 0, semantic: 0 };
    return this.ctx.intelligence.invalidateProject(user.tenantId, projectId, reason);
  }

  /**
   * The cost analyst's deterministic first pass: measured escalation, cache and budget signals,
   * each with the evidence behind it. Turning one into a change goes through an improvement
   * proposal and an evaluation; nothing here changes routing on its own.
   */
  @Get("recommendations")
  @MinRole("engineer")
  async recommendations(@CurrentUser() user: AuthUser) {
    const since = new Date(Date.now() - 30 * 86_400_000);
    return tx(this.ctx, user, async (t) => {
      const recs: Array<{
        key: string;
        title: string;
        area: string;
        detail: string;
        evidence: Record<string, unknown>;
        expectedSavingsUsd: number | null;
      }> = [];
      const perTier = await t
        .select({
          workloadClass: modelRequests.workloadClass,
          provider: modelRequests.provider,
          model: modelRequests.model,
          level: modelRequests.escalationLevel,
          samples: count(),
          ok: sql<number>`count(*) filter (where ${modelRequests.status} = 'completed')`,
          cost: sql<number>`coalesce(avg(${modelRequests.costUsd}), 0)`,
          latency: sql<number>`coalesce(avg(${modelRequests.latencyMs}), 0)`,
        })
        .from(modelRequests)
        .where(and(gte(modelRequests.createdAt, since), eq(modelRequests.cacheHit, false)))
        .groupBy(
          modelRequests.workloadClass,
          modelRequests.provider,
          modelRequests.model,
          modelRequests.escalationLevel,
        );
      for (const wc of [...new Set(perTier.map((p) => p.workloadClass))]) {
        const tiers = perTier.filter((p) => p.workloadClass === wc).sort((a, b) => a.level - b.level);
        const base = tiers.filter((x) => x.level === 0).reduce((s, x) => s + num(x.samples), 0);
        const escalated = tiers.filter((x) => x.level > 0).reduce((s, x) => s + num(x.samples), 0);
        if (base >= 20 && escalated / base > 0.3) {
          const stats: TierStats[] = tiers.map((x) => ({
            provider: x.provider,
            model: x.model,
            samples: num(x.samples),
            passRate: num(x.ok) / Math.max(1, num(x.samples)),
            meanCostUsd: num(x.cost),
            meanLatencyMs: num(x.latency),
          }));
          const current = estimatePolicy(stats);
          const startHigher = estimatePolicy(stats.slice(1));
          recs.push({
            key: `escalation:${wc}`,
            title: `Start ${wc} work on the stronger tier`,
            area: "routing",
            detail: `${Math.round((escalated / base) * 100)}% of ${wc} calls escalate. Starting at the next tier is estimated at $${startHigher.expectedCostUsd.toFixed(4)} per call against $${current.expectedCostUsd.toFixed(4)} now.`,
            evidence: { base, escalated, current, startHigher },
            expectedSavingsUsd: Math.max(0, (current.expectedCostUsd - startHigher.expectedCostUsd) * base),
          });
        }
      }
      const [repeat] = await t
        .select({
          repeats: sql<number>`count(*) - count(distinct ${modelRequests.purpose} || ':' || coalesce(${modelRequests.taskId}, ''))`,
          hits: sql<number>`count(*) filter (where ${modelRequests.cacheHit})`,
          total: count(),
        })
        .from(modelRequests)
        .where(gte(modelRequests.createdAt, since));
      if (num(repeat?.total) >= 50 && num(repeat?.hits) / num(repeat?.total) < 0.05) {
        recs.push({
          key: "cache:low-hit-rate",
          title: "Cache hit rate is under 5%",
          area: "caching",
          detail:
            "Check that stable instructions come first and that agents with repeatable lookups have exact caching on.",
          evidence: { total: num(repeat?.total), hits: num(repeat?.hits) },
          expectedSavingsUsd: null,
        });
      }
      const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
      const burn = await t
        .select({
          id: projects.id,
          name: projects.name,
          budget: projects.monthlyBudgetUsd,
          spent: sum(costLedger.amountUsd),
        })
        .from(projects)
        .leftJoin(
          costLedger,
          and(eq(costLedger.projectId, projects.id), gte(costLedger.createdAt, monthStart)),
        )
        .groupBy(projects.id);
      for (const b of burn) {
        if (b.budget > 0 && num(b.spent) / b.budget > 0.8) {
          recs.push({
            key: `budget:${b.id}`,
            title: `${b.name} is above 80% of its monthly budget`,
            area: "budget",
            detail: `$${num(b.spent).toFixed(2)} of $${b.budget.toFixed(2)} spent this month.`,
            evidence: { spent: num(b.spent), budget: b.budget },
            expectedSavingsUsd: null,
          });
        }
      }
      return recs;
    });
  }

  @Post("recommendations/propose")
  @MinRole("engineer")
  async propose(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const input = parse(
      z.object({
        title: z.string().min(3).max(300),
        area: z.string().max(50),
        hypothesis: z.string().min(10).max(4000),
        evidence: z.array(z.unknown()).default([]),
        expectedSavingsUsd: z.number().nullable().default(null),
      }),
      body,
    );
    return tx(this.ctx, user, async (t) => {
      const [row] = await t
        .insert(improvementProposals)
        .values({
          id: newId(),
          tenantId: user.tenantId,
          title: input.title,
          area: input.area,
          hypothesis: input.hypothesis,
          evidence: input.evidence,
          expectedSavingsUsd: input.expectedSavingsUsd,
          createdBy: { type: "user", id: user.id },
        })
        .returning();
      return row;
    });
  }

  @Get("budget/:projectId")
  async budget(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    return tx(this.ctx, user, async (t) => {
      const p = await assertProjectAccess(t, user, projectId);
      const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
      const [s] = await t
        .select({ total: sum(costLedger.amountUsd) })
        .from(costLedger)
        .where(and(eq(costLedger.projectId, projectId), gte(costLedger.createdAt, monthStart)));
      return {
        projectId,
        monthlyBudgetUsd: p.monthlyBudgetUsd,
        spentUsd: num(s?.total),
        remainingUsd: Math.max(0, p.monthlyBudgetUsd - num(s?.total)),
      };
    });
  }
}
