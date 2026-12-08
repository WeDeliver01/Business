import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
} from "@nestjs/common";
import { ApprovalDecisionInput, type RiskTier } from "@forge/contracts";
import { and, approvalRequests, desc, eq, inArray, recordEvent, workflows } from "@forge/database";
import { canApprove } from "@forge/policy";
import { CurrentUser, MinRole, type AuthUser } from "../auth/auth.js";
import { accessibleProjectIds, assertProjectAccess, parse, tx } from "../common/http.js";
import { CTX, type ApiContext } from "../context.js";

@Controller("approvals")
export class ApprovalsController {
  constructor(@Inject(CTX) private readonly ctx: ApiContext) {}

  @Get()
  async list(@CurrentUser() user: AuthUser, @Query() q: { status?: string; projectId?: string }) {
    return tx(this.ctx, user, async (t) => {
      const allowed = await accessibleProjectIds(t, user);
      const rows = await t
        .select()
        .from(approvalRequests)
        .where(
          and(
            q.status ? inArray(approvalRequests.status, q.status.split(",")) : undefined,
            q.projectId
              ? eq(approvalRequests.projectId, q.projectId)
              : allowed
                ? inArray(approvalRequests.projectId, allowed.length ? allowed : ["-"])
                : undefined,
          ),
        )
        .orderBy(desc(approvalRequests.createdAt))
        .limit(200);
      return rows.map((r) => ({
        ...r,
        canDecide:
          r.status === "pending" && canApprove(user.role, r.risk as RiskTier) && r.requestedBy.id !== user.id,
      }));
    });
  }

  @Get(":id")
  async get(@CurrentUser() user: AuthUser, @Param("id") id: string) {
    return tx(this.ctx, user, async (t) => {
      const [a] = await t.select().from(approvalRequests).where(eq(approvalRequests.id, id)).limit(1);
      if (!a) throw new NotFoundException("Approval not found");
      await assertProjectAccess(t, user, a.projectId);
      return {
        ...a,
        canDecide:
          a.status === "pending" && canApprove(user.role, a.risk as RiskTier) && a.requestedBy.id !== user.id,
      };
    });
  }

  /**
   * Records a human decision and tells the waiting workflow. The decision is committed first; the
   * signal is a fast path, and the workflow also re-reads the record, so a lost signal only delays.
   */
  @Post(":id/decision")
  @MinRole("reviewer")
  async decide(@CurrentUser() user: AuthUser, @Param("id") id: string, @Body() body: unknown) {
    const input = parse(ApprovalDecisionInput, body);
    const { approval, temporalWorkflowId } = await tx(this.ctx, user, async (t) => {
      const [a] = await t
        .select()
        .from(approvalRequests)
        .where(eq(approvalRequests.id, id))
        .for("update")
        .limit(1);
      if (!a) throw new NotFoundException("Approval not found");
      await assertProjectAccess(t, user, a.projectId, "reviewer");
      if (a.status !== "pending") throw new ConflictException(`This request is already ${a.status}`);
      if (a.expiresAt && a.expiresAt.getTime() < Date.now()) {
        await t.update(approvalRequests).set({ status: "expired" }).where(eq(approvalRequests.id, id));
        throw new ConflictException("This request has expired");
      }
      if (a.requestedBy.id === user.id) throw new ForbiddenException("You cannot decide a request you made");
      if (!canApprove(user.role, a.risk as RiskTier))
        throw new ForbiddenException(`A ${a.risk}-risk request needs a more senior approver`);
      const [updated] = await t
        .update(approvalRequests)
        .set({ status: input.decision, decidedBy: user.id, decidedAt: new Date(), reason: input.reason })
        .where(and(eq(approvalRequests.id, id), eq(approvalRequests.status, "pending")))
        .returning();
      await recordEvent(t, user.tenantId, {
        eventType: input.decision === "granted" ? "approval.granted" : "approval.rejected",
        actor: { type: "user", id: user.id, name: user.name },
        projectId: a.projectId,
        workflowId: a.workflowId,
        taskId: a.taskId,
        data: { approvalId: id, action: a.action, risk: a.risk, reason: input.reason },
      });
      const [wf] = a.workflowId
        ? await t
            .select({ tid: workflows.temporalWorkflowId })
            .from(workflows)
            .where(eq(workflows.id, a.workflowId))
        : [];
      return { approval: updated!, temporalWorkflowId: wf?.tid ?? null };
    });
    let signalled = false;
    if (temporalWorkflowId) {
      signalled = await this.ctx.orchestrator
        .approvalDecided(temporalWorkflowId, {
          approvalId: id,
          decision: input.decision,
          decidedBy: user.id,
          reason: input.reason,
        })
        .then(() => true)
        .catch(() => false);
    }
    return { approval, signalled };
  }
}
