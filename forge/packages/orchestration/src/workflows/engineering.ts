import {
  ApplicationFailure,
  condition,
  proxyActivities,
  setHandler,
  workflowInfo,
} from "@temporalio/workflow";
import {
  approvalDecidedSignal,
  cancelSignal,
  pauseSignal,
  resumeSignal,
  statusQuery,
  type ActorRef,
  type AgentTaskWorkflowInput,
  type ApprovalDecision,
  type EngineeringActivities,
  type EngineeringWorkflowInput,
  type PlannedSubtask,
  type SubtaskView,
  type WorkflowStatusView,
} from "../definitions.js";
import { isWriter, planWaves } from "../plan-waves.js";

const quick = proxyActivities<EngineeringActivities>({
  startToCloseTimeout: "2 minutes",
  retry: {
    maximumAttempts: 5,
    initialInterval: "1 second",
    backoffCoefficient: 2,
    nonRetryableErrorTypes: ["PolicyViolation", "InvalidTransitionError", "NotFound"],
  },
});
const agents = proxyActivities<EngineeringActivities>({
  startToCloseTimeout: "90 minutes",
  heartbeatTimeout: "2 minutes",
  retry: {
    maximumAttempts: 3,
    initialInterval: "10 seconds",
    backoffCoefficient: 3,
    nonRetryableErrorTypes: ["PolicyViolation", "InvalidTransitionError", "NotFound", "BudgetExceededError"],
  },
});
const slow = proxyActivities<EngineeringActivities>({
  startToCloseTimeout: "45 minutes",
  heartbeatTimeout: "2 minutes",
  retry: {
    maximumAttempts: 3,
    initialInterval: "5 seconds",
    backoffCoefficient: 2,
    nonRetryableErrorTypes: ["PolicyViolation", "NotFound"],
  },
});

const APPROVAL_TTL_MS = 7 * 24 * 3600 * 1000;
const SYSTEM: ActorRef = { type: "system", id: "orchestrator", name: "FORGE orchestrator" };

class Stop extends Error {
  constructor(
    readonly status: "failed" | "rejected" | "cancelled",
    message: string,
  ) {
    super(message);
  }
}

/** Shared signal handling: approvals, pause, resume, cancel. */
function controls(view: WorkflowStatusView) {
  const decisions = new Map<string, ApprovalDecision>();
  let cancelReason = "";
  setHandler(approvalDecidedSignal, (d) => {
    decisions.set(d.approvalId, d);
  });
  setHandler(pauseSignal, () => {
    view.paused = true;
  });
  setHandler(resumeSignal, () => {
    view.paused = false;
  });
  setHandler(cancelSignal, (c) => {
    view.cancelled = true;
    cancelReason = `Cancelled by ${c.by}${c.reason ? `: ${c.reason}` : ""}`;
  });
  setHandler(statusQuery, () => view);

  const checkpoint = async () => {
    await condition(() => !view.paused || view.cancelled);
    if (view.cancelled) throw new Stop("cancelled", cancelReason);
  };

  /** Waits for a human decision. The signal is the fast path; a periodic read covers a lost signal. */
  const awaitApproval = async (tenantId: string, approvalId: string): Promise<ApprovalDecision> => {
    view.pendingApprovals = [...new Set([...view.pendingApprovals, approvalId])];
    const deadline = Date.now() + APPROVAL_TTL_MS;
    try {
      while (Date.now() < deadline) {
        const got = await condition(() => decisions.has(approvalId) || view.cancelled, "15 minutes");
        if (view.cancelled) throw new Stop("cancelled", cancelReason);
        if (got) return decisions.get(approvalId)!;
        const s = await quick.getApprovalStatus({ tenantId, approvalId });
        if (s.status === "granted" || s.status === "rejected") {
          return {
            approvalId,
            decision: s.status,
            decidedBy: s.decidedBy ?? "unknown",
            reason: s.reason ?? undefined,
          };
        }
        if (s.status === "expired" || s.status === "cancelled")
          throw new Stop("rejected", `Approval ${approvalId} ${s.status}`);
      }
      throw new Stop("rejected", `Approval ${approvalId} expired without a decision`);
    } finally {
      view.pendingApprovals = view.pendingApprovals.filter((a) => a !== approvalId);
    }
  };
  return { checkpoint, awaitApproval };
}

/**
 * The engineering workflow: plan, approve the plan when risky, execute subtasks with independent
 * review and rework, verify with tests, ask a human before anything leaves the sandbox, deliver a
 * pull request, and record what was learned. Durable: every step survives worker restarts.
 */
export async function engineeringWorkflow(input: EngineeringWorkflowInput): Promise<WorkflowStatusView> {
  const view: WorkflowStatusView = {
    phase: "starting",
    paused: false,
    cancelled: false,
    pendingApprovals: [],
    tasks: [],
    costUsd: 0,
  };
  const { checkpoint, awaitApproval } = controls(view);
  const maxRework = input.maxReworkCycles ?? 2;
  const base = { tenantId: input.tenantId, projectId: input.projectId, workflowId: input.workflowId };
  let sandboxId: string | null = null;

  const waitingOnHuman = async (taskId: string, on: boolean) => {
    await quick.setWorkflowStatus({
      tenantId: input.tenantId,
      workflowId: input.workflowId,
      status: on ? "waiting_for_human" : "running",
    });
    await quick.setTaskStatus({
      tenantId: input.tenantId,
      taskId,
      status: on ? "waiting_for_human" : "running",
    });
  };

  try {
    const root = await quick.startWorkflowRecord({
      tenantId: input.tenantId,
      workflowId: input.workflowId,
      rootTaskId: input.rootTaskId,
      temporalRunId: workflowInfo().runId,
    });
    if (!root.hasRepository) throw new Stop("failed", "The project has no repository connected");
    view.phase = "preparing";
    const ws = await slow.prepareWorkspace({ ...base, taskId: input.rootTaskId });
    sandboxId = ws.sandboxId;

    // ------------------------------------------------------------ plan
    view.phase = "planning";
    await checkpoint();
    const plan = await agents.runAgentTask({
      ...base,
      taskId: input.rootTaskId,
      agentSlug: "project-director",
      sandboxId,
      attempt: 0,
      inputs: [],
    });
    view.costUsd += plan.costUsd;
    if (plan.result.outcome !== "completed")
      throw new Stop("failed", `Planning did not complete: ${plan.result.summary}`);
    const subtasks = await quick.createSubtasks({
      ...base,
      parentTaskId: input.rootTaskId,
      plan: plan.result.plan,
      createdBy: plan.agentId,
    });
    view.tasks = subtasks.map((t): SubtaskView => ({ ...t, status: "queued", attempts: 0, reviewCycles: 0 }));

    const risky =
      root.riskLevel === "high" ||
      root.riskLevel === "critical" ||
      subtasks.some((t) => t.riskLevel === "high" || t.riskLevel === "critical");
    if (input.requirePlanApproval || risky) {
      view.phase = "awaiting_plan_approval";
      const { approvalId } = await quick.requestApproval({
        ...base,
        taskId: input.rootTaskId,
        action: "plan.execute",
        risk: risky ? "high" : "moderate",
        summary: `Approve the plan for "${root.title}": ${subtasks.length} tasks`,
        detail: {
          plan: plan.result.plan
            .map((p, i) => `${i + 1}. [${p.role}, ${p.riskLevel}] ${p.title}: ${p.objective}`)
            .join("\n"),
          risks: subtasks
            .filter((t) => t.riskLevel === "high" || t.riskLevel === "critical")
            .map((t) => `${t.title} is ${t.riskLevel} risk`),
        },
        requestedBy: { type: "agent", id: plan.agentId, name: "Project Director" },
      });
      await waitingOnHuman(input.rootTaskId, true);
      const d = await awaitApproval(input.tenantId, approvalId);
      if (d.decision === "rejected")
        throw new Stop("rejected", `Plan rejected by ${d.decidedBy}${d.reason ? `: ${d.reason}` : ""}`);
      await waitingOnHuman(input.rootTaskId, false);
    }

    // ------------------------------------------------------------ execute
    view.phase = "executing";
    const results = new Map<string, string>();
    const runSubtask = async (task: PlannedSubtask) => {
      const v = view.tasks.find((x) => x.id === task.id)!;
      const upstream = task.dependsOn
        .filter((d) => results.has(d))
        .map((d) => ({
          label: `Result of ${view.tasks.find((x) => x.id === d)?.title ?? d}`,
          content: results.get(d)!,
        }));
      let inputs = [{ label: "Overall objective", content: root.title }, ...upstream];
      let attempt = 0;
      for (;;) {
        await checkpoint();
        v.status = "running";
        v.attempts++;
        await quick.setTaskStatus({ tenantId: input.tenantId, taskId: task.id, status: "running" });
        const out = await agents.runAgentTask({
          ...base,
          taskId: task.id,
          agentSlug: task.role,
          sandboxId,
          attempt,
          inputs,
        });
        view.costUsd += out.costUsd;

        if (out.pendingApprovals.length) {
          v.status = "waiting_for_human";
          await waitingOnHuman(task.id, true);
          for (const approvalId of out.pendingApprovals) {
            const d = await awaitApproval(input.tenantId, approvalId);
            if (d.decision === "rejected")
              throw new Stop("rejected", `${task.title}: a required action was rejected by ${d.decidedBy}`);
          }
          await waitingOnHuman(task.id, false);
          attempt++;
          inputs = [
            ...inputs,
            {
              label: "Approvals",
              content: "The actions you requested were approved. Repeat them now and finish the task.",
            },
          ];
          continue;
        }
        if (out.result.outcome !== "completed") {
          v.status = "failed";
          await quick.setTaskStatus({
            tenantId: input.tenantId,
            taskId: task.id,
            status: "failed",
            reason: out.result.summary,
            result: out.result,
            agentId: out.agentId,
          });
          throw new Stop("failed", `${task.title} ${out.result.outcome}: ${out.result.summary}`);
        }
        if (!isWriter(task.role)) {
          v.status = "completed";
          await quick.setTaskStatus({
            tenantId: input.tenantId,
            taskId: task.id,
            status: "completed",
            result: out.result,
            agentId: out.agentId,
          });
          results.set(task.id, out.result.summary);
          return;
        }
        // Independent review: a different agent decides whether the work is accepted.
        v.status = "review";
        await quick.setTaskStatus({
          tenantId: input.tenantId,
          taskId: task.id,
          status: "review",
          result: out.result,
          agentId: out.agentId,
        });
        const review = await agents.runAgentTask({
          ...base,
          taskId: task.id,
          agentSlug: "code-reviewer",
          sandboxId,
          attempt: v.reviewCycles,
          inputs: [
            { label: "Author's summary", content: out.result.summary },
            {
              label: "Author's findings",
              content: out.result.findings.map((f) => `- ${f.summary}`).join("\n"),
            },
          ],
        });
        view.costUsd += review.costUsd;
        if (review.result.verdict === "approve") {
          v.status = "completed";
          await quick.setTaskStatus({
            tenantId: input.tenantId,
            taskId: task.id,
            status: "completed",
            result: out.result,
            agentId: out.agentId,
          });
          results.set(task.id, out.result.summary);
          return;
        }
        v.reviewCycles++;
        if (v.reviewCycles > maxRework || review.result.verdict === "reject") {
          v.status = "failed";
          await quick.setTaskStatus({
            tenantId: input.tenantId,
            taskId: task.id,
            status: "failed",
            reason: `Review ${review.result.verdict ?? "failed"}: ${review.result.summary}`,
          });
          throw new Stop("failed", `${task.title} did not pass review after ${v.reviewCycles} cycles`);
        }
        attempt++;
        inputs = [
          ...inputs,
          {
            label: `Review feedback (cycle ${v.reviewCycles})`,
            content: `${review.result.summary}\n${review.result.findings.map((f) => `- ${f.summary}`).join("\n")}`,
          },
        ];
      }
    };
    for (const wave of planWaves(subtasks)) {
      const writers = wave.filter((t) => isWriter(t.role));
      if (writers.length > 1) for (const t of wave) await runSubtask(t);
      else await Promise.all(wave.map(runSubtask));
    }

    // ------------------------------------------------------------ verify
    view.phase = "verifying";
    await checkpoint();
    const ver = await slow.runVerification({ ...base, taskId: input.rootTaskId, sandboxId });
    view.verification = { status: ver.status, passed: ver.passed, failed: ver.failed };
    if (ver.status === "failed" || ver.status === "error")
      throw new Stop("failed", `Verification ${ver.status}: ${ver.failed} tests failing`);
    if (ver.files.length === 0) throw new Stop("failed", "The work produced no changes to deliver");

    if (risky) {
      view.phase = "security_review";
      const sec = await agents.runAgentTask({
        ...base,
        taskId: input.rootTaskId,
        agentSlug: "security-reviewer",
        sandboxId,
        attempt: 0,
        inputs: [{ label: "Changed files", content: ver.files.join("\n") }],
      });
      view.costUsd += sec.costUsd;
      if (sec.result.verdict !== "approve")
        throw new Stop(
          "failed",
          `Security review ${sec.result.verdict ?? sec.result.outcome}: ${sec.result.summary}`,
        );
    }

    // ------------------------------------------------------------ human approval before delivery
    view.phase = "awaiting_merge_approval";
    const summary = view.tasks
      .map(
        (t) => `- ${t.title}: ${t.status}${t.reviewCycles ? ` after ${t.reviewCycles} review cycles` : ""}`,
      )
      .join("\n");
    const { approvalId } = await quick.requestApproval({
      ...base,
      taskId: input.rootTaskId,
      action: "pull_request.create",
      risk: risky ? "high" : "moderate",
      summary: `Open a pull request for "${root.title}" (${ver.files.length} files, ${ver.passed} tests passing)`,
      detail: {
        diff: ver.diff,
        plan: summary,
        evidence: [
          { kind: "test", ref: ver.testRunId ?? "", detail: `${ver.passed} passed, ${ver.failed} failed` },
        ],
        rollback: "Close the pull request and delete the branch; nothing is merged without a human.",
      },
      requestedBy: SYSTEM,
    });
    await waitingOnHuman(input.rootTaskId, true);
    const decision = await awaitApproval(input.tenantId, approvalId);
    if (decision.decision === "rejected")
      throw new Stop(
        "rejected",
        `Delivery rejected by ${decision.decidedBy}${decision.reason ? `: ${decision.reason}` : ""}`,
      );
    await waitingOnHuman(input.rootTaskId, false);

    view.phase = "delivering";
    const pr = await slow.openPullRequest({
      ...base,
      taskId: input.rootTaskId,
      sandboxId,
      title: `FORGE: ${root.title}`,
      body: `${summary}\n\nTests: ${ver.passed} passed, ${ver.failed} failed.\nApproved by ${decision.decidedBy}.`,
    });
    view.pullRequest = pr;

    view.phase = "learning";
    await quick.recordLearning({
      ...base,
      rootTaskId: input.rootTaskId,
      outcome: "completed",
      summary: `${root.title}: delivered ${ver.files.length} changed files (${ver.files.slice(0, 10).join(", ")}) with ${ver.passed} passing tests.`,
      evidence: [
        { kind: "test", ref: ver.testRunId ?? "" },
        { kind: "pull_request", ref: pr.url ?? pr.branch },
      ],
    });
    await quick.finishWorkflow({
      tenantId: input.tenantId,
      workflowId: input.workflowId,
      rootTaskId: input.rootTaskId,
      status: "completed",
      reason: pr.url ? `Pull request ${pr.url}` : `Branch ${pr.branch} ready`,
      actor: SYSTEM,
    });
    view.phase = "completed";
    return view;
  } catch (err) {
    const stop =
      err instanceof Stop ? err : new Stop("failed", err instanceof Error ? err.message : String(err));
    view.phase = stop.status;
    view.error = stop.message;
    await quick.finishWorkflow({
      tenantId: input.tenantId,
      workflowId: input.workflowId,
      rootTaskId: input.rootTaskId,
      status: stop.status,
      reason: stop.message,
      actor: SYSTEM,
    });
    if (stop.status === "failed" && !(err instanceof Stop))
      throw ApplicationFailure.nonRetryable(stop.message, "EngineeringWorkflowFailed");
    return view;
  } finally {
    if (sandboxId) await quick.destroyWorkspace({ tenantId: input.tenantId, sandboxId });
  }
}

/** One agent, one task: investigations, research questions and stand-alone reviews. */
export async function agentTaskWorkflow(input: AgentTaskWorkflowInput): Promise<WorkflowStatusView> {
  const view: WorkflowStatusView = {
    phase: "starting",
    paused: false,
    cancelled: false,
    pendingApprovals: [],
    tasks: [],
    costUsd: 0,
  };
  const { checkpoint, awaitApproval } = controls(view);
  const base = { tenantId: input.tenantId, projectId: input.projectId, workflowId: input.workflowId };
  let sandboxId: string | null = null;
  try {
    const root = await quick.startWorkflowRecord({
      tenantId: input.tenantId,
      workflowId: input.workflowId,
      rootTaskId: input.taskId,
      temporalRunId: workflowInfo().runId,
    });
    if (input.needsWorkspace) {
      if (!root.hasRepository) throw new Stop("failed", "The project has no repository connected");
      view.phase = "preparing";
      sandboxId = (await slow.prepareWorkspace({ ...base, taskId: input.taskId })).sandboxId;
    }
    view.phase = "executing";
    view.tasks = [
      {
        id: input.taskId,
        title: root.title,
        role: input.agentSlug,
        riskLevel: root.riskLevel,
        status: "running",
        attempts: 0,
        reviewCycles: 0,
        dependsOn: [],
      },
    ];
    let attempt = 0;
    for (;;) {
      await checkpoint();
      view.tasks[0]!.attempts++;
      const out = await agents.runAgentTask({
        ...base,
        taskId: input.taskId,
        agentSlug: input.agentSlug,
        sandboxId,
        attempt,
        inputs: [],
      });
      view.costUsd += out.costUsd;
      if (out.pendingApprovals.length) {
        for (const a of out.pendingApprovals) {
          const d = await awaitApproval(input.tenantId, a);
          if (d.decision === "rejected") throw new Stop("rejected", `Action rejected by ${d.decidedBy}`);
        }
        attempt++;
        continue;
      }
      await quick.setTaskStatus({
        tenantId: input.tenantId,
        taskId: input.taskId,
        status: out.result.outcome === "completed" ? "completed" : "failed",
        reason: out.result.summary,
        result: out.result,
        agentId: out.agentId,
      });
      view.tasks[0]!.status = out.result.outcome;
      const status = out.result.outcome === "completed" ? "completed" : "failed";
      await quick.finishWorkflow({
        tenantId: input.tenantId,
        workflowId: input.workflowId,
        rootTaskId: input.taskId,
        status,
        reason: out.result.summary,
        actor: SYSTEM,
      });
      view.phase = status;
      return view;
    }
  } catch (err) {
    const stop =
      err instanceof Stop ? err : new Stop("failed", err instanceof Error ? err.message : String(err));
    view.phase = stop.status;
    view.error = stop.message;
    await quick.finishWorkflow({
      tenantId: input.tenantId,
      workflowId: input.workflowId,
      rootTaskId: input.taskId,
      status: stop.status,
      reason: stop.message,
      actor: SYSTEM,
    });
    return view;
  } finally {
    if (sandboxId) await quick.destroyWorkspace({ tenantId: input.tenantId, sandboxId });
  }
}
