import {
  type ArgumentsHost,
  BadRequestException,
  Catch,
  ConflictException,
  type ExceptionFilter,
  ForbiddenException,
  HttpException,
  NotFoundException,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { Response } from "express";
import { ZodError, type z } from "zod";
import { InvalidTransitionError, type UserRole } from "@forge/contracts";
import { and, eq, projectMembers, projects, withTenant, type TenantTx } from "@forge/database";
import { MemoryValidationError } from "@forge/memory";
import { PolicyViolation, roleAtLeast } from "@forge/policy";
import type { AuthUser } from "../auth/auth.js";
import type { ApiContext } from "../context.js";

export function parse<S extends z.ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data ?? {});
  if (!r.success) {
    throw new BadRequestException({
      message: "Invalid request",
      issues: r.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }
  return r.data;
}

/** A tenant-scoped transaction for the signed-in user: row-level security does the isolation. */
export function tx<T>(ctx: ApiContext, user: AuthUser, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
  return withTenant(ctx.db, { tenantId: user.tenantId, userId: user.id }, fn);
}

/** Owners and admins see every project in the workspace; everyone else sees projects they belong to. */
export async function accessibleProjectIds(t: TenantTx, user: AuthUser): Promise<string[] | null> {
  if (roleAtLeast(user.role, "admin")) return null;
  const rows = await t
    .select({ id: projectMembers.projectId })
    .from(projectMembers)
    .where(eq(projectMembers.userId, user.id));
  return rows.map((r) => r.id);
}

export async function assertProjectAccess(
  t: TenantTx,
  user: AuthUser,
  projectId: string,
  minRole: UserRole = "viewer",
): Promise<typeof projects.$inferSelect> {
  const [p] = await t.select().from(projects).where(eq(projects.id, projectId)).limit(1);
  if (!p) throw new NotFoundException("Project not found");
  if (!roleAtLeast(user.role, minRole)) throw new ForbiddenException(`Requires the ${minRole} role or above`);
  if (roleAtLeast(user.role, "admin")) return p;
  const [m] = await t
    .select()
    .from(projectMembers)
    .where(and(eq(projectMembers.projectId, projectId), eq(projectMembers.userId, user.id)))
    .limit(1);
  // Not found rather than forbidden: membership is not disclosed.
  if (!m) throw new NotFoundException("Project not found");
  return p;
}

export function pageParams(q: { limit?: string; cursor?: string }): { limit: number; cursor: string | null } {
  const limit = Math.min(Math.max(Number(q.limit ?? 50) || 50, 1), 200);
  return { limit, cursor: q.cursor || null };
}

export function page<T extends { id: string }>(
  rows: T[],
  limit: number,
): { items: T[]; nextCursor: string | null } {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? items[items.length - 1]!.id : null };
}

function pgCode(err: unknown): string | undefined {
  let e: unknown = err;
  while (e && typeof e === "object") {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

/** Maps domain errors to HTTP answers without leaking internals. */
@Catch()
export class ForgeExceptionFilter implements ExceptionFilter {
  catch(err: unknown, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse<Response>();
    let http: HttpException;
    if (err instanceof HttpException) http = err;
    else if (err instanceof PolicyViolation)
      http = new ForbiddenException({ message: err.message, rule: err.rule });
    else if (err instanceof InvalidTransitionError) http = new ConflictException(err.message);
    else if (err instanceof MemoryValidationError) http = new BadRequestException(err.message);
    else if (err instanceof ZodError)
      http = new BadRequestException({ message: "Invalid request", issues: err.issues });
    else if (pgCode(err) === "23505")
      http = new ConflictException("A record with these values already exists");
    else if (pgCode(err) === "42501") http = new ForbiddenException("Not permitted");
    else if (err instanceof Error && err.message.startsWith("Workflow engine unavailable"))
      http = new ServiceUnavailableException(err.message);
    else {
      console.error(err);
      res.status(500).json({ statusCode: 500, message: "Internal error" });
      return;
    }
    const body = http.getResponse();
    res
      .status(http.getStatus())
      .json(typeof body === "string" ? { statusCode: http.getStatus(), message: body } : body);
  }
}
