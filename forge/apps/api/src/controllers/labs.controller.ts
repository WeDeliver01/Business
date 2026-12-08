import {
  Body,
  ConflictException,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { z } from "zod";
import {
  CreateExperimentInput,
  CreateResearchBriefInput,
  newId,
  RecordExperimentRunInput,
  RecordFindingInput,
  RecordSourceInput,
} from "@forge/contracts";
import {
  agentRuns,
  agents,
  and,
  asc,
  count,
  desc,
  eq,
  experimentRuns,
  experiments,
  gte,
  improvementProposals,
  inArray,
  modelRequests,
  recordEvent,
  researchBriefs,
  researchFindings,
  researchSources,
  simulationRuns,
  sql,
  taskDependencies,
  tasks,
  type TenantTx,
} from "@forge/database";
import {
  compareRoutingPolicies,
  simulateWorkforce,
  WorkforceScenario,
  type TierStats,
} from "@forge/simulation";
import { CurrentUser, MinRole, type AuthUser } from "../auth/auth.js";
import { accessibleProjectIds, assertProjectAccess, parse, tx } from "../common/http.js";
import { launchTask } from "../common/launch.js";
import { CTX, type ApiContext } from "../context.js";

type Metric = { name: string; direction: string; unit: string };

/**
 * Compares each candidate with the control, metric by metric, against the experiment's own
 * acceptance thresholds. Means are reported with run counts so thin evidence is visible.
 */
export function analyseExperiment(
  exp: {
    control: string;
    candidates: string[];
    metrics: Metric[];
    acceptance: Array<{ metric: string; minImprovementPct: number; maxRegressionPct: number }>;
  },
  runs: Array<{ variant: string; metrics: Record<string, number> }>,
) {
  const stats = (variant: string, metric: string) => {
    const xs = runs
      .filter((r) => r.variant === variant && typeof r.metrics[metric] === "number")
      .map((r) => r.metrics[metric]!);
    const mean = xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
    const sd =
      xs.length > 1 && mean !== null
        ? Math.sqrt(xs.reduce((s, x) => s + (x - mean) ** 2, 0) / (xs.length - 1))
        : null;
    return { n: xs.length, mean, sd };
  };
  const candidates = exp.candidates.map((variant) => {
    const metrics = exp.metrics.map((m) => {
      const c = stats(exp.control, m.name);
      const v = stats(variant, m.name);
      const improvementPct =
        c.mean !== null && v.mean !== null && c.mean !== 0
          ? ((m.direction === "lower_is_better" ? c.mean - v.mean : v.mean - c.mean) / Math.abs(c.mean)) * 100
          : null;
      const rule = exp.acceptance.find((a) => a.metric === m.name);
      const meets =
        improvementPct === null
          ? null
          : rule
            ? improvementPct >= rule.minImprovementPct
            : improvementPct >= -(exp.acceptance[0]?.maxRegressionPct ?? 0);
      return {
        metric: m.name,
        unit: m.unit,
        control: c,
        candidate: v,
        improvementPct,
        meetsAcceptance: meets,
      };
    });
    const enough = metrics.every((m) => m.control.n >= 3 && m.candidate.n >= 3);
    return {
      variant,
      metrics,
      accepted: enough && metrics.every((m) => m.meetsAcceptance === true),
      enoughRuns: enough,
    };
  });
  return { candidates, recommended: candidates.find((c) => c.accepted)?.variant ?? null };
}

@Controller()
export class LabsController {
  constructor(@Inject(CTX) private readonly ctx: ApiContext) {}

  // ------------------------------------------------------------------ research lab

  @Get("research/briefs")
  async briefs(@CurrentUser() user: AuthUser, @Query() q: { projectId?: string }) {
    return tx(this.ctx, user, async (t) => {
      const allowed = await accessibleProjectIds(t, user);
      if (q.projectId) await assertProjectAccess(t, user, q.projectId);
      return t
        .select()
        .from(researchBriefs)
        .where(
          q.projectId
            ? eq(researchBriefs.projectId, q.projectId)
            : allowed
              ? inArray(researchBriefs.projectId, allowed.length ? allowed : ["-"])
              : undefined,
        )
        .orderBy(desc(researchBriefs.createdAt));
    });
  }

  @Post("research/briefs")
  @MinRole("engineer")
  async createBrief(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const input = parse(CreateResearchBriefInput, body);
    return tx(this.ctx, user, async (t) => {
      await assertProjectAccess(t, user, input.projectId, "engineer");
      const [row] = await t
        .insert(researchBriefs)
        .values({
          id: newId(),
          tenantId: user.tenantId,
          ...input,
          dueAt: input.dueAt ? new Date(input.dueAt) : null,
          createdBy: user.id,
        })
        .returning();
      return row;
    });
  }

  private async brief(t: TenantTx, user: AuthUser, id: string) {
    const [b] = await t.select().from(researchBriefs).where(eq(researchBriefs.id, id)).limit(1);
    if (!b) throw new NotFoundException("Brief not found");
    await assertProjectAccess(t, user, b.projectId);
    return b;
  }

  @Get("research/briefs/:id")
  async getBrief(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return tx(this.ctx, user, async (t) => {
      const b = await this.brief(t, user, id);
      const sources = await t
        .select()
        .from(researchSources)
        .where(eq(researchSources.briefId, id))
        .orderBy(asc(researchSources.retrievedAt));
      const findings = await t
        .select()
        .from(researchFindings)
        .where(eq(researchFindings.briefId, id))
        .orderBy(asc(researchFindings.createdAt));
      return { ...b, sources, findings };
    });
  }

  @Post("research/briefs/:id/sources")
  @MinRole("engineer")
  async addSource(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: unknown) {
    const input = parse(RecordSourceInput, body);
    return tx(this.ctx, user, async (t) => {
      await this.brief(t, user, id);
      const [row] = await t
        .insert(researchSources)
        .values({
          id: newId(),
          tenantId: user.tenantId,
          briefId: id,
          ...input,
          publishedAt: input.publishedAt ?? null,
        })
        .returning();
      return row;
    });
  }

  @Post("research/briefs/:id/findings")
  @MinRole("engineer")
  async addFinding(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: unknown) {
    const input = parse(RecordFindingInput, body);
    return tx(this.ctx, user, async (t) => {
      const b = await this.brief(t, user, id);
      if (input.kind === "fact" && input.sourceIds.length === 0)
        throw new ConflictException("A fact needs at least one source");
      const [row] = await t
        .insert(researchFindings)
        .values({ id: newId(), tenantId: user.tenantId, briefId: id, ...input })
        .returning();
      await recordEvent(t, user.tenantId, {
        eventType: "research.finding.recorded",
        actor: { type: "user", id: user.id, name: user.name },
        projectId: b.projectId,
        data: { briefId: id, findingId: row!.id, kind: input.kind, confidence: input.confidence },
      });
      return row;
    });
  }

  @Post("research/briefs/:id/conclude")
  @MinRole("reviewer")
  async conclude(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: unknown) {
    const { conclusion, remember } = parse(
      z.object({ conclusion: z.string().min(10).max(8000), remember: z.boolean().default(true) }),
      body,
    );
    const b = await tx(this.ctx, user, async (t) => {
      const b = await this.brief(t, user, id);
      await t
        .update(researchBriefs)
        .set({ status: "concluded", conclusion, updatedAt: new Date() })
        .where(eq(researchBriefs.id, id));
      return b;
    });
    if (remember) {
      const sources = await tx(this.ctx, user, (t) =>
        t.select().from(researchSources).where(eq(researchSources.briefId, id)),
      );
      await this.ctx.memory.record(
        user.tenantId,
        {
          projectId: b.projectId,
          memoryClass: "technical",
          title: `Research: ${b.question.slice(0, 200)}`,
          content: conclusion,
          status: sources.length ? "verified" : "hypothesis",
          confidence: b.confidenceStandard === "high" ? 0.85 : b.confidenceStandard === "medium" ? 0.7 : 0.5,
          sources: sources.map((s) => ({
            kind: "url",
            ref: s.url,
            retrievedAt: s.retrievedAt.toISOString(),
          })),
          dataClassification: "internal",
          tags: [`brief:${id}`],
        },
        { type: "user", id: user.id, name: user.name },
      );
    }
    return { ok: true };
  }

  /** Hands the brief to the Research Analyst as a durable task. */
  @Post("research/briefs/:id/run")
  @MinRole("engineer")
  async runBrief(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    const b = await tx(this.ctx, user, (t) => this.brief(t, user, id));
    const launched = await launchTask(this.ctx, user, b.projectId, {
      title: `Research: ${b.question.slice(0, 150)}`,
      objective: `${b.question}\n\nScope: ${b.scope || "unspecified"}\nSources to inspect: ${b.sourcesToInspect.join(", ") || "primary sources"}\nExpected output: ${b.expectedOutput}\nConfidence standard: ${b.confidenceStandard}`,
      kind: "research",
      acceptanceCriteria: [
        "Every claim cites a source with URL and retrieval date",
        "Facts are separated from interpretation",
        "Each finding states a confidence",
      ],
      riskLevel: "low",
      priority: 3,
      budget: { maxUsd: 2, maxInputTokens: 1_000_000, maxOutputTokens: 100_000 },
      contextRefs: [`brief:${id}`],
      requirePlanApproval: false,
    });
    await tx(this.ctx, user, (t) =>
      t
        .update(researchBriefs)
        .set({ status: "in_progress", taskId: launched.taskId, updatedAt: new Date() })
        .where(eq(researchBriefs.id, id)),
    );
    return launched;
  }

  // ------------------------------------------------------------------ experiments

  @Get("experiments")
  async experiments(@CurrentUser() user: AuthUser, @Query() q: { projectId?: string }) {
    return tx(this.ctx, user, async (t) => {
      const allowed = await accessibleProjectIds(t, user);
      if (q.projectId) await assertProjectAccess(t, user, q.projectId);
      return t
        .select()
        .from(experiments)
        .where(
          q.projectId
            ? eq(experiments.projectId, q.projectId)
            : allowed
              ? inArray(experiments.projectId, allowed.length ? allowed : ["-"])
              : undefined,
        )
        .orderBy(desc(experiments.createdAt));
    });
  }

  @Post("experiments")
  @MinRole("engineer")
  async createExperiment(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const input = parse(CreateExperimentInput, body);
    return tx(this.ctx, user, async (t) => {
      await assertProjectAccess(t, user, input.projectId, "engineer");
      const [row] = await t
        .insert(experiments)
        .values({
          id: newId(),
          tenantId: user.tenantId,
          ...input,
          benchmark: input.benchmark ?? null,
          createdBy: user.id,
        })
        .returning();
      return row;
    });
  }

  private async experiment(t: TenantTx, user: AuthUser, id: string) {
    const [e] = await t.select().from(experiments).where(eq(experiments.id, id)).limit(1);
    if (!e) throw new NotFoundException("Experiment not found");
    await assertProjectAccess(t, user, e.projectId);
    return e;
  }

  @Get("experiments/:id")
  async getExperiment(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return tx(this.ctx, user, async (t) => {
      const e = await this.experiment(t, user, id);
      const runs = await t
        .select()
        .from(experimentRuns)
        .where(eq(experimentRuns.experimentId, id))
        .orderBy(asc(experimentRuns.createdAt));
      return { ...e, runs, analysis: analyseExperiment(e, runs) };
    });
  }

  @Post("experiments/:id/runs")
  @MinRole("engineer")
  async recordRun(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: unknown) {
    const input = parse(RecordExperimentRunInput, body);
    return tx(this.ctx, user, async (t) => {
      const e = await this.experiment(t, user, id);
      if (![e.control, ...e.candidates].includes(input.variant))
        throw new ConflictException(`Unknown variant ${input.variant}`);
      if (e.status === "concluded")
        throw new ConflictException("The experiment is concluded; start a new one");
      const [row] = await t
        .insert(experimentRuns)
        .values({ id: newId(), tenantId: user.tenantId, experimentId: id, ...input })
        .returning();
      if (e.status === "defined")
        await t
          .update(experiments)
          .set({ status: "running", updatedAt: new Date() })
          .where(eq(experiments.id, id));
      return row;
    });
  }

  @Post("experiments/:id/conclude")
  @MinRole("reviewer")
  async concludeExperiment(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    const { e, analysis, runs } = await tx(this.ctx, user, async (t) => {
      const e = await this.experiment(t, user, id);
      const runs = await t.select().from(experimentRuns).where(eq(experimentRuns.experimentId, id));
      const analysis = analyseExperiment(e, runs);
      await t
        .update(experiments)
        .set({
          status: "concluded",
          conclusion: analysis as unknown as Record<string, unknown>,
          updatedAt: new Date(),
        })
        .where(eq(experiments.id, id));
      await recordEvent(t, user.tenantId, {
        eventType: "experiment.completed",
        actor: { type: "user", id: user.id, name: user.name },
        projectId: e.projectId,
        data: { experimentId: id, recommended: analysis.recommended },
      });
      return { e, analysis, runs };
    });
    await this.ctx.memory.record(
      user.tenantId,
      {
        projectId: e.projectId,
        memoryClass: "experimental",
        title: `Experiment: ${e.title}`,
        content: `Hypothesis: ${e.hypothesis}\nResult: ${analysis.recommended ? `${analysis.recommended} met the acceptance criteria` : "no candidate met the acceptance criteria"}.\n${JSON.stringify(analysis.candidates.map((c) => ({ variant: c.variant, accepted: c.accepted, metrics: c.metrics.map((m) => ({ metric: m.metric, improvementPct: m.improvementPct })) })))}`,
        status: runs.length ? "verified" : "hypothesis",
        confidence: analysis.candidates.every((c) => c.enoughRuns) ? 0.8 : 0.5,
        sources: runs.slice(0, 50).map((r) => ({ kind: "experiment_run", ref: r.id })),
        dataClassification: "internal",
        tags: [`experiment:${id}`],
      },
      { type: "user", id: user.id, name: user.name },
    );
    return analysis;
  }

  // ------------------------------------------------------------------ simulation lab

  @Get("simulation/runs")
  async simulationRuns(@CurrentUser() user: AuthUser) {
    return tx(this.ctx, user, (t) =>
      t.select().from(simulationRuns).orderBy(desc(simulationRuns.createdAt)).limit(100),
    );
  }

  @Post("simulation/workforce")
  @MinRole("engineer")
  async simulate(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const scenario = parse(WorkforceScenario, body);
    const results = simulateWorkforce(scenario);
    return tx(this.ctx, user, async (t) => {
      const [row] = await t
        .insert(simulationRuns)
        .values({
          id: newId(),
          tenantId: user.tenantId,
          name: scenario.name,
          config: scenario as unknown as Record<string, unknown>,
          results: results as unknown as Record<string, unknown>,
          seed: scenario.seed,
          createdBy: user.id,
        })
        .returning();
      return row;
    });
  }

  /**
   * Builds a scenario from a planned task and this workspace's measured history: per-role duration
   * and cost from past agent runs, failure rates from their outcomes.
   */
  @Post("simulation/from-task/:taskId")
  @MinRole("engineer")
  async fromTask(@CurrentUser() user: AuthUser, @Param("taskId") taskId: string, @Body() body: unknown) {
    const opts = parse(
      z.object({
        iterations: z.number().int().min(100).max(20000).default(2000),
        seed: z.number().int().default(1),
        concurrency: z.record(z.string(), z.number().int().min(1).max(50)).default({}),
      }),
      body,
    );
    const scenario = await tx(this.ctx, user, async (t) => {
      const [root] = await t.select().from(tasks).where(eq(tasks.id, taskId)).limit(1);
      if (!root) throw new NotFoundException("Task not found");
      await assertProjectAccess(t, user, root.projectId);
      const subtasks = await t.select().from(tasks).where(eq(tasks.parentTaskId, taskId));
      if (!subtasks.length)
        throw new ConflictException("The task has no plan yet; simulate once it has been planned");
      const deps = await t
        .select()
        .from(taskDependencies)
        .where(
          inArray(
            taskDependencies.taskId,
            subtasks.map((s) => s.id),
          ),
        );
      const history = await t
        .select({
          role: agents.role,
          runs: count(),
          p50: sql<number>`percentile_cont(0.5) within group (order by extract(epoch from (${agentRuns.finishedAt} - ${agentRuns.startedAt})) / 60)`,
          p90: sql<number>`percentile_cont(0.9) within group (order by extract(epoch from (${agentRuns.finishedAt} - ${agentRuns.startedAt})) / 60)`,
          cost: sql<number>`avg(${agentRuns.costUsd})`,
          costSd: sql<number>`coalesce(stddev(${agentRuns.costUsd}), 0)`,
          failed: sql<number>`count(*) filter (where ${agentRuns.outcome} <> 'completed')`,
        })
        .from(agentRuns)
        .innerJoin(agents, eq(agents.id, agentRuns.agentId))
        .where(
          and(
            gte(agentRuns.startedAt, new Date(Date.now() - 90 * 86_400_000)),
            sql`${agentRuns.finishedAt} is not null`,
          ),
        )
        .groupBy(agents.role);
      const roles = [...new Set(subtasks.map((s) => s.role ?? "backend-engineer"))];
      return {
        name: `Plan for ${root.title}`,
        seed: opts.seed,
        iterations: opts.iterations,
        roles: roles.map((role) => ({ role, concurrency: opts.concurrency[role] ?? 1 })),
        tasks: subtasks.map((s) => {
          const h = history.find((x) => x.role === s.role);
          const runs = Number(h?.runs ?? 0);
          return {
            id: s.id,
            title: s.title,
            role: s.role ?? "backend-engineer",
            dependsOn: deps.filter((d) => d.taskId === s.id).map((d) => d.dependsOnTaskId),
            durationMinutes:
              runs >= 3
                ? { p50: Math.max(0.1, Number(h!.p50)), p90: Math.max(0.2, Number(h!.p90)) }
                : { p50: 20, p90: 60 },
            costUsd: runs >= 3 ? { mean: Number(h!.cost), sd: Number(h!.costSd) } : { mean: 0.5, sd: 0.2 },
            failureRate: runs >= 3 ? Math.min(0.9, Number(h!.failed) / runs) : 0.1,
            reworkRate: 0.15,
            maxAttempts: 3,
            approvalRequired: s.riskLevel === "high" || s.riskLevel === "critical",
          };
        }),
        humanApprovalMinutes: { p50: 60, p90: 480 },
        budgetUsd: root.budget.maxUsd,
      };
    });
    return this.simulate(user, scenario);
  }

  /** What-if for routing: measured pass rates and costs per model for one workload class. */
  @Post("simulation/routing")
  @MinRole("engineer")
  async routing(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const input = parse(
      z.object({
        workloadClass: z.string(),
        minSuccessRate: z.number().min(0).max(1).default(0.95),
        candidates: z
          .array(
            z.object({
              name: z.string(),
              tiers: z.array(z.object({ provider: z.string(), model: z.string() })).min(1),
            }),
          )
          .min(1)
          .max(10),
        assumed: z
          .array(
            z.object({
              provider: z.string(),
              model: z.string(),
              passRate: z.number().min(0).max(1),
              meanCostUsd: z.number().min(0),
              meanLatencyMs: z.number().min(0).default(0),
            }),
          )
          .default([]),
      }),
      body,
    );
    const measured = await tx(this.ctx, user, (t) =>
      t
        .select({
          provider: modelRequests.provider,
          model: modelRequests.model,
          samples: count(),
          ok: sql<number>`count(*) filter (where ${modelRequests.status} = 'completed')`,
          cost: sql<number>`coalesce(avg(${modelRequests.costUsd}), 0)`,
          latency: sql<number>`coalesce(avg(${modelRequests.latencyMs}), 0)`,
        })
        .from(modelRequests)
        .where(
          and(
            eq(modelRequests.workloadClass, input.workloadClass),
            eq(modelRequests.cacheHit, false),
            gte(modelRequests.createdAt, new Date(Date.now() - 90 * 86_400_000)),
          ),
        )
        .groupBy(modelRequests.provider, modelRequests.model),
    );
    const stat = (provider: string, model: string): TierStats => {
      const m = measured.find((x) => x.provider === provider && x.model === model);
      if (m && Number(m.samples) > 0)
        return {
          provider,
          model,
          samples: Number(m.samples),
          passRate: Number(m.ok) / Number(m.samples),
          meanCostUsd: Number(m.cost),
          meanLatencyMs: Number(m.latency),
        };
      const a = input.assumed.find((x) => x.provider === provider && x.model === model);
      return {
        provider,
        model,
        samples: 0,
        passRate: a?.passRate ?? 0.5,
        meanCostUsd: a?.meanCostUsd ?? 0,
        meanLatencyMs: a?.meanLatencyMs ?? 0,
      };
    };
    return {
      workloadClass: input.workloadClass,
      ranked: compareRoutingPolicies(
        input.candidates.map((c) => ({ name: c.name, tiers: c.tiers.map((x) => stat(x.provider, x.model)) })),
        { minSuccessRate: input.minSuccessRate },
      ),
      note: "Tiers with fewer than 30 measured samples are flagged lowConfidence; unmeasured tiers use the assumptions you supplied.",
    };
  }

  // ------------------------------------------------------------------ meta-engineering

  @Get("improvements")
  async improvements(@CurrentUser() user: AuthUser) {
    return tx(this.ctx, user, (t) =>
      t.select().from(improvementProposals).orderBy(desc(improvementProposals.createdAt)).limit(200),
    );
  }

  /** Improvements to FORGE itself are decided by people; accepting one never applies it automatically. */
  @Post("improvements/:id/decision")
  @MinRole("admin")
  async decideImprovement(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: unknown) {
    const { decision } = parse(
      z.object({ decision: z.enum(["accepted", "rejected", "needs_evaluation"]) }),
      body,
    );
    return tx(this.ctx, user, async (t) => {
      const [row] = await t
        .update(improvementProposals)
        .set({ status: decision, decidedBy: user.id, decidedAt: new Date() })
        .where(eq(improvementProposals.id, id))
        .returning();
      if (!row) throw new NotFoundException("Proposal not found");
      return row;
    });
  }
}
