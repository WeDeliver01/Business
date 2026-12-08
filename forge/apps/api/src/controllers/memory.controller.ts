import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { z } from "zod";
import { roleAtLeast } from "@forge/policy";
import { CreateMemoryInput, newId } from "@forge/contracts";
import { decisionRecords, desc, eq, recordEvent } from "@forge/database";
import { KnowledgeGraph } from "@forge/memory";
import { CurrentUser, MinRole, type AuthUser } from "../auth/auth.js";
import { assertProjectAccess, parse, tx } from "../common/http.js";
import { CTX, type ApiContext } from "../context.js";

@Controller()
export class MemoryController {
  private readonly graph: KnowledgeGraph;
  constructor(@Inject(CTX) private readonly ctx: ApiContext) {
    this.graph = new KnowledgeGraph(ctx.db);
  }

  private async access(
    user: AuthUser,
    projectId: string | null | undefined,
    min: "viewer" | "engineer" = "viewer",
  ) {
    if (projectId) await tx(this.ctx, user, (t) => assertProjectAccess(t, user, projectId, min));
  }

  @Get("memory")
  async list(
    @CurrentUser() user: AuthUser,
    @Query() q: { projectId?: string; memoryClass?: string; status?: string; limit?: string },
  ) {
    await this.access(user, q.projectId);
    // Without a project, only owners and admins may list across the workspace.
    if (!q.projectId && !roleAtLeast(user.role, "admin")) throw new BadRequestException("Choose a project");
    return this.ctx.memory.list(user.tenantId, {
      projectId: q.projectId,
      memoryClass: q.memoryClass,
      status: q.status,
      limit: Number(q.limit ?? 100) || 100,
    });
  }

  @Post("memory")
  @MinRole("engineer")
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const input = parse(CreateMemoryInput, body);
    await this.access(user, input.projectId, "engineer");
    return this.ctx.memory.record(user.tenantId, input, { type: "user", id: user.id, name: user.name });
  }

  @Post("memory/search")
  async search(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const input = parse(
      z.object({
        projectId: z.string(),
        query: z.string().min(2).max(2000),
        includeHypotheses: z.boolean().default(false),
        maxRecords: z.number().int().min(1).max(50).default(10),
      }),
      body,
    );
    await this.access(user, input.projectId);
    return this.ctx.memory.retrieve({
      tenantId: user.tenantId,
      projectId: input.projectId,
      query: input.query,
      includeHypotheses: input.includeHypotheses,
      maxRecords: input.maxRecords,
    });
  }

  @Get("memory/:id")
  async get(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    const m = await this.ctx.memory.get(user.tenantId, id);
    if (!m) throw new NotFoundException("Memory not found");
    await this.access(user, m.projectId);
    return m;
  }

  /** Humans verify with evidence; agents can only propose. */
  @Post("memory/:id/verify")
  @MinRole("reviewer")
  async verify(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: unknown) {
    const { evidence } = parse(
      z.object({ evidence: z.array(z.object({ kind: z.string(), ref: z.string().min(1) })).min(1) }),
      body,
    );
    const m = await this.ctx.memory.get(user.tenantId, id);
    if (!m) throw new NotFoundException("Memory not found");
    await this.access(user, m.projectId, "viewer");
    return this.ctx.memory.verify(user.tenantId, id, evidence, {
      type: "user",
      id: user.id,
      name: user.name,
    });
  }

  @Post("memory/:id/supersede")
  @MinRole("engineer")
  async supersede(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: unknown) {
    const input = parse(CreateMemoryInput, body);
    const m = await this.ctx.memory.get(user.tenantId, id);
    if (!m) throw new NotFoundException("Memory not found");
    await this.access(user, m.projectId, "engineer");
    return this.ctx.memory.supersede(user.tenantId, id, input, {
      type: "user",
      id: user.id,
      name: user.name,
    });
  }

  @Get("projects/:projectId/knowledge-graph")
  async knowledge(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    await this.access(user, projectId);
    return this.graph.neighbourhood(user.tenantId, projectId);
  }

  @Get("projects/:projectId/knowledge-graph/:nodeId/impact")
  async impact(
    @CurrentUser() user: AuthUser,
    @Param("projectId") projectId: string,
    @Param("nodeId") nodeId: string,
  ) {
    await this.access(user, projectId);
    return this.graph.impact(user.tenantId, nodeId);
  }

  @Get("projects/:projectId/decisions")
  async decisions(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string) {
    return tx(this.ctx, user, async (t) => {
      await assertProjectAccess(t, user, projectId);
      return t
        .select()
        .from(decisionRecords)
        .where(eq(decisionRecords.projectId, projectId))
        .orderBy(desc(decisionRecords.createdAt));
    });
  }

  @Post("projects/:projectId/decisions")
  @MinRole("engineer")
  async decide(@CurrentUser() user: AuthUser, @Param("projectId") projectId: string, @Body() body: unknown) {
    const input = parse(
      z.object({
        title: z.string().min(3).max(300),
        context: z.string().min(3),
        decision: z.string().min(3),
        consequences: z.string().default(""),
        supersedes: z.string().optional(),
        taskId: z.string().optional(),
      }),
      body,
    );
    return tx(this.ctx, user, async (t) => {
      await assertProjectAccess(t, user, projectId, "engineer");
      const [row] = await t
        .insert(decisionRecords)
        .values({
          id: newId(),
          tenantId: user.tenantId,
          projectId,
          taskId: input.taskId ?? null,
          title: input.title,
          context: input.context,
          decision: input.decision,
          consequences: input.consequences,
          supersedes: input.supersedes ?? null,
          createdBy: { type: "user", id: user.id },
        })
        .returning();
      if (input.supersedes)
        await t
          .update(decisionRecords)
          .set({ status: "superseded" })
          .where(eq(decisionRecords.id, input.supersedes));
      await recordEvent(t, user.tenantId, {
        eventType: "memory.recorded",
        actor: { type: "user", id: user.id, name: user.name },
        projectId,
        data: { decisionId: row!.id, title: input.title },
      });
      return row;
    });
  }
}
