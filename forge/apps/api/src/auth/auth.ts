import { createHash, randomBytes } from "node:crypto";
import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request } from "express";
import type { UserRole } from "@forge/contracts";
import { sql } from "@forge/database";
import { roleAtLeast } from "@forge/policy";
import { CTX, type ApiContext } from "../context.js";

export const SESSION_COOKIE = "forge_session";
export const CSRF_HEADER = "x-forge-csrf";

export interface AuthUser {
  id: string;
  tenantId: string;
  role: UserRole;
  email: string;
  name: string;
  sessionId: string;
  via: "cookie" | "bearer";
}

export type AuthedRequest = Request & { user?: AuthUser };

const PUBLIC_KEY = "forge:public";
const ROLE_KEY = "forge:min-role";

/** Marks a route as reachable without a session. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Minimum workspace role for a route. */
export const MinRole = (role: UserRole) => SetMetadata(ROLE_KEY, role);

export const CurrentUser = createParamDecorator((_data: unknown, ctx: ExecutionContext): AuthUser => {
  const user = ctx.switchToHttp().getRequest<AuthedRequest>().user;
  if (!user) throw new UnauthorizedException();
  return user;
});

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newSessionToken(): string {
  return randomBytes(32).toString("base64url");
}

export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Every request is authenticated unless the route is marked public. Sessions come from an HttpOnly
 * cookie (browser) or a bearer token (API clients). Cookie-authenticated writes must carry a custom
 * header, which a cross-site form cannot send.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(CTX) private readonly ctx: ApiContext,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const bearer = req.headers.authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
    const cookie = readCookie(req.headers.cookie, SESSION_COOKIE);
    const token = bearer ?? cookie;
    if (!token) throw new UnauthorizedException("Sign in required");
    const rows = await this.ctx.db.execute<{
      session_id: string;
      user_id: string;
      tenant_id: string;
      role: string;
      email: string;
      name: string;
    }>(sql`select * from forge_session_lookup(${hashToken(token)})`);
    const row = rows.rows[0];
    if (!row) throw new UnauthorizedException("Session expired or revoked");
    const via = bearer ? "bearer" : "cookie";
    if (via === "cookie" && UNSAFE.has(req.method) && !req.headers[CSRF_HEADER]) {
      throw new ForbiddenException(`Missing ${CSRF_HEADER} header`);
    }
    req.user = {
      id: row.user_id,
      tenantId: row.tenant_id,
      role: row.role as UserRole,
      email: row.email,
      name: row.name,
      sessionId: row.session_id,
      via,
    };
    const min = this.reflector.getAllAndOverride<UserRole | undefined>(ROLE_KEY, targets);
    if (min && !roleAtLeast(req.user.role, min))
      throw new ForbiddenException(`Requires the ${min} role or above`);
    return true;
  }
}
