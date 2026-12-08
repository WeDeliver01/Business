import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { z } from "zod";
import { CreateDefectInput, newId } from "@forge/contracts";
import {
  alerts,
  and,
  count,
  defects,
  desc,
  eq,
  events,
  inArray,
  isNull,
  lt,
  recordEvent,
  reviewFindings,
  sandboxes,
  sql,
  testRuns,
  toolInvocations,
  workerHeartbeats,
} from "@forge/database";
import { CurrentUser, MinRole, Public, type AuthUser } from "../auth/auth.js";
import { accessibleProjectIds, assertProjectAccess, page, pageParams, parse, tx } from "../common/http.js";
import { CTX, type ApiContext } from "../context.js";

@Controller()
export class OperationsController {
  constructor(@Inject(CTX) private readonly ctx: ApiContext) {}

  // ------------------------------------------------------------------ health

  @Public()
  @Get("healthz")
  health() {
    return { ok: true };
  }

  @Public()
  @Get("readyz")
  async ready() {
    const db = await this.ctx.db
      .execute(sql`select 1`)
      .then(() => true)
      .catch(() => false);
    const redis = this.ctx.redis
      ? await this.ctx.redis
          .ping()
          .then(() => true)
          .catch(() => false)
      : true;
    return { ok: db && redis, db, redis };
  }

  // ------------------------------------------------------------------ testing lab

  @Get("test-runs")
  async testRuns(
    @CurrentUser() user: AuthUser,
    @Query() q: { projectId?: string; limit?: string; cursor?: string },
  ) {
    const { limit, cursor } = pageParams(q);
    return tx(this.ctx, user, async (t) => {
      const allowed = await accessibleProjectIds(t, user);
      if (q.projectId) await assertProjectAccess(t, user, q.projectId);
      const rows = await t
        .select()
        .from(testRuns)
        .where(
          and(
            q.projectId
              ? eq(testRuns.projectId, q.projectId)
              : allowed
                ? inArray(testRuns.projectId, allowed.length ? allowed : ["-"])
                : undefined,
            cursor ? lt(testRuns.id, cursor) : undefined,
          ),
        )
        .orderBy(desc(testRuns.id))
        .limit(limit + 1);
      return page(rows, limit);
    });
  }

  @Get("defects")
  async defects(@CurrentUser() user: AuthUser, @Query() q: { projectId?: string; status?: string }) {
    return tx(this.ctx, user, async (t) => {
      const allowed = await accessibleProjectIds(t, user);
      if (q.projectId) await assertProjectAccess(t, user, q.projectId);
      return t
        .select()
        .from(defects)
        .where(
          and(
            q.projectId
              ? eq(defects.projectId, q.projectId)
              : allowed
                ? inArray(defects.projectId, allowed.length ? allowed : ["-"])
                : undefined,
            q.status ? inArray(defects.status, q.status.split(",")) : undefined,
          ),
        )
        .orderBy(desc(defects.createdAt))
        .limit(500);
    });
  }

  /** Defects with the same signal fingerprint are linked as duplicates instead of opened twice. */
  @Post("defects")
  @MinRole("engineer")
  async createDefect(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const input = parse(CreateDefectInput, body);
    return tx(this.ctx, user, async (t) => {
      await assertProjectAccess(t, user, input.projectId, "engineer");
      const [dupe] = input.signalFingerprint
        ? await t
            .select()
            .from(defects)
            .where(
              and(
                eq(defects.projectId, input.projectId),
                eq(defects.signalFingerprint, input.signalFingerprint),
                inArray(defects.status, ["open", "triaged", "in_progress"]),
              ),
            )
            .limit(1)
        : [];
      const [row] = await t
        .insert(defects)
        .values({
          id: newId(),
          tenantId: user.tenantId,
          ...input,
          signalFingerprint: input.signalFingerprint ?? null,
          status: dupe ? "duplicate" : "open",
          duplicateOf: dupe?.id ?? null,
        })
        .returning();
      await recordEvent(t, user.tenantId, {
        eventType: "defect.detected",
        actor: { type: "user", id: user.id, name: user.name },
        projectId: input.projectId,
        data: { defectId: row!.id, severity: input.severity, duplicateOf: dupe?.id ?? null },
      });
      return row;
    });
  }

  @Patch("defects/:id")
  @MinRole("engineer")
  async updateDefect(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: unknown) {
    const input = parse(
      z.object({
        status: z
          .enum(["open", "triaged", "in_progress", "fixed", "verified", "wont_fix", "duplicate"])
          .optional(),
        regressionTestRef: z.string().max(500).optional(),
      }),
      body,
    );
    return tx(this.ctx, user, async (t) => {
      const [d] = await t.select().from(defects).where(eq(defects.id, id)).limit(1);
      if (!d) throw new NotFoundException("Defect not found");
      await assertProjectAccess(t, user, d.projectId, "engineer");
      if (input.status === "verified" && !(input.regressionTestRef ?? d.regressionTestRef)) {
        throw new BadRequestException("A defect is verified only with a regression test reference");
      }
      const [row] = await t.update(defects).set(input).where(eq(defects.id, id)).returning();
      return row;
    });
  }

  @Get("review-findings")
  async findings(@CurrentUser() user: AuthUser, @Query() q: { projectId?: string }) {
    return tx(this.ctx, user, async (t) => {
      const allowed = await accessibleProjectIds(t, user);
      if (q.projectId) await assertProjectAccess(t, user, q.projectId);
      return t
        .select()
        .from(reviewFindings)
        .where(
          q.projectId
            ? eq(reviewFindings.projectId, q.projectId)
            : allowed
              ? inArray(reviewFindings.projectId, allowed.length ? allowed : ["-"])
              : undefined,
        )
        .orderBy(desc(reviewFindings.createdAt))
        .limit(500);
    });
  }

  // ------------------------------------------------------------------ audit

  @Get("audit/events")
  @MinRole("reviewer")
  async audit(
    @CurrentUser() user: AuthUser,
    @Query()
    q: {
      projectId?: string;
      taskId?: string;
      type?: string;
      actorType?: string;
      limit?: string;
      cursor?: string;
    },
  ) {
    const { limit, cursor } = pageParams(q);
    return tx(this.ctx, user, async (t) => {
      const allowed = await accessibleProjectIds(t, user);
      if (q.projectId) await assertProjectAccess(t, user, q.projectId);
      const rows = await t
        .select()
        .from(events)
        .where(
          and(
            q.projectId
              ? eq(events.projectId, q.projectId)
              : allowed
                ? sql`(${events.projectId} is null or ${inArray(events.projectId, allowed.length ? allowed : ["-"])})`
                : undefined,
            q.taskId ? eq(events.taskId, q.taskId) : undefined,
            q.type ? inArray(events.eventType, q.type.split(",")) : undefined,
            q.actorType ? sql`${events.actor}->>'type' = ${q.actorType}` : undefined,
            cursor ? lt(events.id, cursor) : undefined,
          ),
        )
        .orderBy(desc(events.id))
        .limit(limit + 1);
      return page(rows, limit);
    });
  }

  @Get("audit/tool-invocations")
  @MinRole("reviewer")
  async tools(
    @CurrentUser() user: AuthUser,
    @Query() q: { projectId?: string; decision?: string; limit?: string; cursor?: string },
  ) {
    const { limit, cursor } = pageParams(q);
    return tx(this.ctx, user, async (t) => {
      if (q.projectId) await assertProjectAccess(t, user, q.projectId);
      const allowed = await accessibleProjectIds(t, user);
      const rows = await t
        .select()
        .from(toolInvocations)
        .where(
          and(
            q.projectId
              ? eq(toolInvocations.projectId, q.projectId)
              : allowed
                ? inArray(toolInvocations.projectId, allowed.length ? allowed : ["-"])
                : undefined,
            q.decision ? eq(toolInvocations.decision, q.decision) : undefined,
            cursor ? lt(toolInvocations.id, cursor) : undefined,
          ),
        )
        .orderBy(desc(toolInvocations.id))
        .limit(limit + 1);
      return page(rows, limit);
    });
  }

  // ------------------------------------------------------------------ infrastructure

  @Get("infrastructure")
  async infrastructure(@CurrentUser() user: AuthUser) {
    const [db, redis, temporal, providers] = await Promise.all([
      this.ctx.db
        .execute(sql`select 1`)
        .then(() => ({ ok: true, detail: "PostgreSQL reachable" }))
        .catch((e: Error) => ({ ok: false, detail: e.message })),
      this.ctx.redis
        ? this.ctx.redis
            .ping()
            .then(() => ({ ok: true, detail: "Redis reachable" }))
            .catch((e: Error) => ({ ok: false, detail: e.message }))
        : { ok: false, detail: "Redis not configured" },
      this.ctx.orchestrator.health(),
      this.ctx.intelligence ? this.ctx.intelligence.health() : Promise.resolve([]),
    ]);
    const workers = await this.ctx.db
      .select()
      .from(workerHeartbeats)
      .orderBy(desc(workerHeartbeats.lastSeenAt));
    const stats = await tx(this.ctx, user, async (t) => {
      const [active] = await t.select({ n: count() }).from(sandboxes).where(eq(sandboxes.status, "active"));
      const open = await t
        .select()
        .from(alerts)
        .where(isNull(alerts.resolvedAt))
        .orderBy(desc(alerts.raisedAt));
      return { activeSandboxes: Number(active?.n ?? 0), alerts: open };
    });
    return {
      services: { database: db, redis, temporal },
      providerMode: this.ctx.providerMode,
      sandboxMode: this.ctx.sandboxMode,
      providers,
      workers: workers.map((w) => ({ ...w, healthy: Date.now() - w.lastSeenAt.getTime() < 90_000 })),
      ...stats,
    };
  }

  @Get("alerts")
  async alerts(@CurrentUser() user: AuthUser, @Query() q: { includeResolved?: string }) {
    return tx(this.ctx, user, (t) =>
      t
        .select()
        .from(alerts)
        .where(q.includeResolved === "true" ? undefined : isNull(alerts.resolvedAt))
        .orderBy(desc(alerts.raisedAt))
        .limit(200),
    );
  }

  @Post("alerts/:id/resolve")
  @MinRole("engineer")
  async resolve(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return tx(this.ctx, user, async (t) => {
      const [row] = await t
        .update(alerts)
        .set({ resolvedAt: new Date() })
        .where(eq(alerts.id, id))
        .returning();
      if (!row) throw new NotFoundException("Alert not found");
      return row;
    });
  }
}
