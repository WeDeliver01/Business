import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
} from "@nestjs/common";
import { z } from "zod";
import { InviteMemberInput, newId, UserRole } from "@forge/contracts";
import { asc, eq, projectMembers, recordEvent, sessions, sql, users } from "@forge/database";
import { CurrentUser, MinRole, type AuthUser } from "../auth/auth.js";
import { hashPassword } from "../auth/password.js";
import { parse, tx } from "../common/http.js";
import { CTX, type ApiContext } from "../context.js";

@Controller("members")
@MinRole("admin")
export class MembersController {
  constructor(@Inject(CTX) private readonly ctx: ApiContext) {}

  @Get()
  async list(@CurrentUser() user: AuthUser) {
    return tx(this.ctx, user, (t) =>
      t
        .select({
          id: users.id,
          email: users.email,
          name: users.name,
          role: users.role,
          createdAt: users.createdAt,
          disabledAt: users.disabledAt,
        })
        .from(users)
        .orderBy(asc(users.createdAt)),
    );
  }

  @Post()
  async invite(@CurrentUser() user: AuthUser, @Body() body: unknown) {
    const input = parse(InviteMemberInput, body);
    if (input.role === "owner" && user.role !== "owner")
      throw new ForbiddenException("Only an owner can add another owner");
    const passwordHash = await hashPassword(input.password);
    return tx(this.ctx, user, async (t) => {
      const taken = await this.ctx.db.execute(sql`select 1 from forge_auth_lookup(${input.email})`);
      if (taken.rows.length) throw new ConflictException("That email already has an account");
      const id = newId();
      await t.insert(users).values({
        id,
        tenantId: user.tenantId,
        email: input.email,
        name: input.name,
        role: input.role,
        passwordHash,
      });
      for (const projectId of input.projectIds)
        await t
          .insert(projectMembers)
          .values({ tenantId: user.tenantId, projectId, userId: id, role: "member" });
      await recordEvent(t, user.tenantId, {
        eventType: "project.updated",
        actor: { type: "user", id: user.id, name: user.name },
        data: { change: "member.added", memberId: id, role: input.role },
      });
      return { id, email: input.email, name: input.name, role: input.role };
    });
  }

  @Patch(":id")
  async update(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: unknown) {
    const input = parse(z.object({ role: UserRole.optional(), disabled: z.boolean().optional() }), body);
    if (id === user.id) throw new ForbiddenException("You cannot change your own role or access");
    return tx(this.ctx, user, async (t) => {
      const [target] = await t.select().from(users).where(eq(users.id, id)).limit(1);
      if (!target) throw new NotFoundException("Member not found");
      if ((target.role === "owner" || input.role === "owner") && user.role !== "owner")
        throw new ForbiddenException("Only an owner can change an owner");
      await t
        .update(users)
        .set({
          ...(input.role ? { role: input.role } : {}),
          ...(input.disabled !== undefined ? { disabledAt: input.disabled ? new Date() : null } : {}),
        })
        .where(eq(users.id, id));
      if (input.disabled || input.role)
        await t.update(sessions).set({ revokedAt: new Date() }).where(eq(sessions.userId, id));
      await recordEvent(t, user.tenantId, {
        eventType: "project.updated",
        actor: { type: "user", id: user.id, name: user.name },
        data: {
          change: "member.updated",
          memberId: id,
          role: input.role ?? null,
          disabled: input.disabled ?? null,
        },
      });
      return { ok: true };
    });
  }
}
