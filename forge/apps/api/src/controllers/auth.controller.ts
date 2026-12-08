import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  Res,
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from "@nestjs/common";
import type { Response } from "express";
import { z } from "zod";
import { newId, SignInInput } from "@forge/contracts";
import { and, desc, eq, isNull, sessions, sql, withTenant } from "@forge/database";
import {
  CurrentUser,
  hashToken,
  newSessionToken,
  Public,
  SESSION_COOKIE,
  type AuthedRequest,
  type AuthUser,
} from "../auth/auth.js";
import { DUMMY_HASH, verifyPassword } from "../auth/password.js";
import { parse, tx } from "../common/http.js";
import { CTX, type ApiContext } from "../context.js";

const SignInBody = SignInInput.extend({ issueToken: z.boolean().default(false) });

@Controller("auth")
export class AuthController {
  constructor(@Inject(CTX) private readonly ctx: ApiContext) {}

  private async throttle(key: string): Promise<void> {
    if (!this.ctx.redis) return;
    const k = `forge:signin:${key}`;
    const n = await this.ctx.redis.incr(k);
    if (n === 1) await this.ctx.redis.expire(k, 900);
    if (n > 10)
      throw new HttpException("Too many sign-in attempts; try again later", HttpStatus.TOO_MANY_REQUESTS);
  }

  @Public()
  @Post("sign-in")
  @HttpCode(200)
  async signIn(@Body() body: unknown, @Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    const input = parse(SignInBody, body);
    await this.throttle(`${input.email.toLowerCase()}:${req.ip ?? ""}`);
    const rows = await this.ctx.db.execute<{
      user_id: string;
      tenant_id: string;
      password_hash: string;
      role: string;
      disabled: boolean;
    }>(sql`select * from forge_auth_lookup(${input.email})`);
    const row = rows.rows[0];
    const ok = await verifyPassword(input.password, row?.password_hash ?? DUMMY_HASH);
    if (!row || !ok || row.disabled) throw new UnauthorizedException("Email or password is incorrect");
    const token = newSessionToken();
    const expiresAt = new Date(Date.now() + this.ctx.sessionHours * 3600_000);
    await withTenant(this.ctx.db, { tenantId: row.tenant_id, userId: row.user_id }, (t) =>
      t.insert(sessions).values({
        id: newId(),
        tenantId: row.tenant_id,
        userId: row.user_id,
        tokenHash: hashToken(token),
        userAgent: String(req.headers["user-agent"] ?? "").slice(0, 300),
        ip: req.ip ?? "",
        expiresAt,
      }),
    );
    res.cookie(SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: "strict",
      secure: this.ctx.secureCookies,
      path: "/",
      expires: expiresAt,
    });
    return {
      user: { id: row.user_id, tenantId: row.tenant_id, role: row.role, email: input.email },
      expiresAt: expiresAt.toISOString(),
      ...(input.issueToken ? { token } : {}),
    };
  }

  @Post("sign-out")
  @HttpCode(200)
  async signOut(@CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    await tx(this.ctx, user, (t) =>
      t.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.id, user.sessionId)),
    );
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  }

  @Get("me")
  me(@CurrentUser() user: AuthUser) {
    const { sessionId: _s, ...rest } = user;
    return { user: rest, providerMode: this.ctx.providerMode, sandboxMode: this.ctx.sandboxMode };
  }

  @Get("sessions")
  async list(@CurrentUser() user: AuthUser) {
    const rows = await tx(this.ctx, user, (t) =>
      t
        .select({
          id: sessions.id,
          userAgent: sessions.userAgent,
          ip: sessions.ip,
          createdAt: sessions.createdAt,
          expiresAt: sessions.expiresAt,
        })
        .from(sessions)
        .where(and(eq(sessions.userId, user.id), isNull(sessions.revokedAt)))
        .orderBy(desc(sessions.createdAt)),
    );
    return rows.map((r) => ({ ...r, current: r.id === user.sessionId }));
  }

  @Delete("sessions/:id")
  async revoke(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    await tx(this.ctx, user, (t) =>
      t
        .update(sessions)
        .set({ revokedAt: new Date() })
        .where(and(eq(sessions.id, id), eq(sessions.userId, user.id))),
    );
    return { ok: true };
  }
}
