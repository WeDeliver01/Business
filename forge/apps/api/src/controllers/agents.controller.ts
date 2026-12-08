import { Body, Controller, Get, Inject, NotFoundException, Param, Post, Put } from "@nestjs/common";
import { z } from "zod";
import { AgentDefinitionInput } from "@forge/contracts";
import { agentRuns, agents, and, avg, count, desc, eq, gte, recordEvent, sql, sum } from "@forge/database";
import { agentVersionHistory, listAgents, loadAgent, saveAgentVersion } from "@forge/agent-runtime";
import { CurrentUser, MinRole, type AuthUser } from "../auth/auth.js";
import { parse, tx } from "../common/http.js";
import { CTX, type ApiContext } from "../context.js";

@Controller("agents")
export class AgentsController {
  constructor(@Inject(CTX) private readonly ctx: ApiContext) {}

  /** The workforce with 30-day performance: runs, outcomes, cost and live load. */
  @Get()
  async list(@CurrentUser() user: AuthUser) {
    return tx(this.ctx, user, async (t) => {
      const defs = await listAgents(t);
      const since = new Date(Date.now() - 30 * 86_400_000);
      const stats = await t
        .select({
          agentId: agentRuns.agentId,
          runs: count(),
          completed: sql<number>`count(*) filter (where ${agentRuns.outcome} = 'completed')`,
          running: sql<number>`count(*) filter (where ${agentRuns.status} = 'running')`,
          cost: sum(agentRuns.costUsd),
          avgSteps: avg(agentRuns.steps),
          avgConfidence: avg(agentRuns.confidence),
        })
        .from(agentRuns)
        .where(gte(agentRuns.startedAt, since))
        .groupBy(agentRuns.agentId);
      return defs.map((d) => {
        const s = stats.find((x) => x.agentId === d.id);
        const runs = Number(s?.runs ?? 0);
        return {
          ...d,
          stats: {
            runs,
            successRate: runs ? Number(s?.completed ?? 0) / runs : null,
            running: Number(s?.running ?? 0),
            costUsd: Number(s?.cost ?? 0),
            avgSteps: s?.avgSteps ? Number(s.avgSteps) : null,
            avgConfidence: s?.avgConfidence ? Number(s.avgConfidence) : null,
          },
          state: Number(s?.running ?? 0) > 0 ? "running" : d.status === "active" ? "available" : "retired",
        };
      });
    });
  }

  @Get(":slug")
  async get(@CurrentUser() user: AuthUser, @Param("slug") slug: string) {
    return tx(this.ctx, user, async (t) => {
      const agent = await loadAgent(t, slug);
      if (!agent) throw new NotFoundException("Agent not found");
      const versions = await agentVersionHistory(t, agent.id);
      const runs = await t
        .select()
        .from(agentRuns)
        .where(eq(agentRuns.agentId, agent.id))
        .orderBy(desc(agentRuns.startedAt))
        .limit(50);
      return {
        agent,
        versions: versions.map((v) => ({
          version: v.version,
          promptHash: v.promptHash,
          createdBy: v.createdBy,
          createdAt: v.createdAt,
        })),
        recentRuns: runs,
      };
    });
  }

  /** A change is a new immutable version. Widening an agent's permissions needs an admin; execute needs an owner. */
  @Put(":slug")
  @MinRole("admin")
  async update(@CurrentUser() user: AuthUser, @Param("slug") slug: string, @Body() body: unknown) {
    const input = parse(AgentDefinitionInput, { ...(body as object), slug });
    return tx(this.ctx, user, (t) =>
      saveAgentVersion(t, user.tenantId, input, {
        type: "user",
        id: user.id,
        name: user.name,
        role: user.role,
      }),
    );
  }

  @Post(":slug/status")
  @MinRole("admin")
  async status(@CurrentUser() user: AuthUser, @Param("slug") slug: string, @Body() body: unknown) {
    const { status } = parse(z.object({ status: z.enum(["active", "retired"]) }), body);
    return tx(this.ctx, user, async (t) => {
      const [row] = await t
        .update(agents)
        .set({ status, updatedAt: new Date() })
        .where(and(eq(agents.slug, slug)))
        .returning();
      if (!row) throw new NotFoundException("Agent not found");
      await recordEvent(t, user.tenantId, {
        eventType: "project.updated",
        actor: { type: "user", id: user.id, name: user.name },
        data: { change: "agent.status", agent: slug, status },
      });
      return { ok: true };
    });
  }
}
