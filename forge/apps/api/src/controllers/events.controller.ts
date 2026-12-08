import { Controller, Get, Inject, Query, Req, Res, ServiceUnavailableException } from "@nestjs/common";
import type { Request, Response } from "express";
import { and, asc, eq, events, gt, inArray, sql } from "@forge/database";
import { toEnvelope } from "@forge/database";
import { CurrentUser, type AuthUser } from "../auth/auth.js";
import { accessibleProjectIds, assertProjectAccess, tx } from "../common/http.js";
import { CTX, type ApiContext } from "../context.js";

@Controller("events")
export class EventsController {
  constructor(@Inject(CTX) private readonly ctx: ApiContext) {}

  /** Recent events after a cursor: the polling fallback and the catch-up after a reconnect. */
  @Get()
  async recent(
    @CurrentUser() user: AuthUser,
    @Query() q: { projectId?: string; after?: string; limit?: string },
  ) {
    const limit = Math.min(Math.max(Number(q.limit ?? 100) || 100, 1), 500);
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
            q.after ? gt(events.id, q.after) : sql`${events.occurredAt} > now() - interval '1 day'`,
          ),
        )
        .orderBy(asc(events.id))
        .limit(limit);
      return rows.map(toEnvelope);
    });
  }

  /** Server-sent events for the console: each notification is re-read under row-level security. */
  @Get("stream")
  async stream(
    @CurrentUser() user: AuthUser,
    @Query() q: { projectId?: string },
    @Req() req: Request,
    @Res() res: Response,
  ) {
    if (!this.ctx.events) throw new ServiceUnavailableException("Live events are not enabled");
    const allowed = await tx(this.ctx, user, async (t) => {
      if (q.projectId) await assertProjectAccess(t, user, q.projectId);
      return accessibleProjectIds(t, user);
    });
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    res.write("retry: 3000\n\n");

    const unsubscribe = this.ctx.events.subscribe((n) => {
      if (n.tenantId !== user.tenantId) return;
      if (q.projectId && n.projectId !== q.projectId) return;
      if (allowed && n.projectId && !allowed.includes(n.projectId)) return;
      void tx(this.ctx, user, (t) => t.select().from(events).where(eq(events.id, n.id)).limit(1))
        .then(([row]) => {
          if (row) res.write(`id: ${row.id}\nevent: forge\ndata: ${JSON.stringify(toEnvelope(row))}\n\n`);
        })
        .catch(() => undefined);
    });
    const ping = setInterval(() => res.write(": keep-alive\n\n"), 20_000);
    const finish = () => {
      clearInterval(ping);
      unsubscribe();
      offClose();
      res.end();
    };
    const offClose = this.ctx.events.onClose(finish);
    req.on("close", finish);
  }
}
