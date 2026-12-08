import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
} from "@nestjs/common";
import { z } from "zod";
import { CreateProjectInput, newId, UpdateProjectInput } from "@forge/contracts";
import {
  and,
  costLedger,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  projectMembers,
  projects,
  recordEvent,
  sum,
  tasks,
  users,
  workflows,
} from "@forge/database";
import { CurrentUser, MinRole, type AuthUser } from "../auth/auth.js";
import { accessibleProjectIds, assertProjectAccess, parse, tx } from "../common/http.js";
import { CTX, type ApiContext } from "../context.js";

const OPEN_STATUSES = [
  "queued",
  "running",
  "waiting_for_tool",
  "waiting_for_human",
  "blocked",
  "review",
  "ready",
  "draft",
];

function monthStart(): Date {
  const n = new Date();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), 1));
}

@Controller("projects")
export class ProjectsController {
  constructor(@Inject(CTX) private readonly ctx: ApiContext) {}

  private checkRepositoryUrl(url: string | undefined) {
    if (!url) return;
    if (url.startsWith("https://")) return;
    if (url.startsWith("file://") && this.ctx.allowLocalRepositories) return;
    throw new BadRequestException("Repository URLs must use https");
  }

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    return tx(this.ctx, user, async (t) => {
      const allowed = await accessibleProjectIds(t, user);
      const filter = and(
        isNull(projects.archivedAt),
        allowed ? inArray(projects.id, allowed.length ? allowed : ["-"]) : undefined,
      );
      const rows = await t.select().from(projects).where(filter).orderBy(projects.name);
      const ids = rows.map((r) => r.id);
      if (!ids.length) return [];
      const spend = await t
        .select({ projectId: costLedger.projectId, total: sum(costLedger.amountUsd) })
        .from(costLedger)
        .where(and(inArray(costLedger.projectId, ids), gte(costLedger.createdAt, monthStart())))
        .groupBy(costLedger.projectId);
      const open = await t
        .select({ projectId: tasks.projectId, n: count() })
        .from(tasks)
        .where(
          and(
            inArray(tasks.projectId, ids),
            inArray(tasks.status, OPEN_STATUSES),
            isNull(tasks.parentTaskId),
          ),
        )
        .groupBy(tasks.projectId);
      return rows.map((p) => ({
        ...p,
        monthSpendUsd: Number(spend.find((s) => s.projectId === p.id)?.total ?? 0),
        openTasks: Number(open.find((o) => o.projectId === p.id)?.n ?? 0),
      }));
    });
  }

  @Post()
  @MinRole("engineer")
  async create(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const input = parse(CreateProjectInput, body);
    this.checkRepositoryUrl(input.repositoryUrl);
    return tx(this.ctx, user, async (t) => {
      const [dupe] = await t
        .select({ id: projects.id })
        .from(projects)
        .where(eq(projects.slug, input.slug))
        .limit(1);
      if (dupe) throw new ConflictException("A project with that slug exists");
      const id = newId();
      const [row] = await t
        .insert(projects)
        .values({
          id,
          tenantId: user.tenantId,
          ...input,
          testCommand: input.testCommand ?? null,
          lintCommand: input.lintCommand ?? null,
          buildCommand: input.buildCommand ?? null,
        })
        .returning();
      await t
        .insert(projectMembers)
        .values({ tenantId: user.tenantId, projectId: id, userId: user.id, role: "maintainer" });
      await recordEvent(t, user.tenantId, {
        eventType: "project.created",
        actor: { type: "user", id: user.id, name: user.name },
        projectId: id,
        data: { slug: input.slug, name: input.name },
      });
      if (input.repositoryUrl || input.repositoryFullName) {
        await recordEvent(t, user.tenantId, {
          eventType: "repository.connected",
          actor: { type: "user", id: user.id, name: user.name },
          projectId: id,
          data: { repository: input.repositoryFullName ?? input.repositoryUrl },
        });
      }
      return row;
    });
  }

  @Get(":id")
  async get(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return tx(this.ctx, user, async (t) => {
      const p = await assertProjectAccess(t, user, id);
      const members = await t
        .select({ userId: users.id, name: users.name, email: users.email, role: projectMembers.role })
        .from(projectMembers)
        .innerJoin(users, eq(users.id, projectMembers.userId))
        .where(eq(projectMembers.projectId, id));
      const recent = await t
        .select()
        .from(workflows)
        .where(eq(workflows.projectId, id))
        .orderBy(desc(workflows.createdAt))
        .limit(20);
      const [spend] = await t
        .select({ total: sum(costLedger.amountUsd) })
        .from(costLedger)
        .where(and(eq(costLedger.projectId, id), gte(costLedger.createdAt, monthStart())));
      return { ...p, members, recentWorkflows: recent, monthSpendUsd: Number(spend?.total ?? 0) };
    });
  }

  @Patch(":id")
  @MinRole("engineer")
  async update(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: unknown) {
    const input = parse(UpdateProjectInput, body);
    this.checkRepositoryUrl(input.repositoryUrl);
    return tx(this.ctx, user, async (t) => {
      await assertProjectAccess(t, user, id, "engineer");
      const { version, ...changes } = input;
      const [row] = await t
        .update(projects)
        .set({ ...changes, version: version + 1, updatedAt: new Date() })
        .where(and(eq(projects.id, id), eq(projects.version, version)))
        .returning();
      if (!row) throw new ConflictException("The project changed since you loaded it; reload and try again");
      await recordEvent(t, user.tenantId, {
        eventType: "project.updated",
        actor: { type: "user", id: user.id, name: user.name },
        projectId: id,
        data: { fields: Object.keys(changes) },
      });
      return row;
    });
  }

  @Post(":id/members")
  @MinRole("admin")
  async addMember(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: unknown) {
    const input = parse(
      z.object({ userId: z.string(), role: z.enum(["maintainer", "member"]).default("member") }),
      body,
    );
    return tx(this.ctx, user, async (t) => {
      await assertProjectAccess(t, user, id, "admin");
      await t
        .insert(projectMembers)
        .values({ tenantId: user.tenantId, projectId: id, userId: input.userId, role: input.role })
        .onConflictDoNothing();
      return { ok: true };
    });
  }

  @Post(":id/archive")
  @MinRole("admin")
  async archive(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return tx(this.ctx, user, async (t) => {
      await assertProjectAccess(t, user, id, "admin");
      await t
        .update(projects)
        .set({ archivedAt: new Date(), updatedAt: new Date() })
        .where(eq(projects.id, id));
      await recordEvent(t, user.tenantId, {
        eventType: "project.updated",
        actor: { type: "user", id: user.id, name: user.name },
        projectId: id,
        data: { change: "archived" },
      });
      return { ok: true };
    });
  }
}
