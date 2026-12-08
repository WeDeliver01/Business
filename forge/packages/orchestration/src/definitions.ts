import { defineQuery, defineSignal } from "@temporalio/workflow";
import type { AgentResult, RiskTier } from "@forge/contracts";

export const TASK_QUEUE = "forge-engineering";

export interface ActorRef {
  type: "user" | "agent" | "system" | "service";
  id: string;
  name?: string;
}

export interface EngineeringWorkflowInput {
  tenantId: string;
  projectId: string;
  /** FORGE's workflow record id (not the Temporal id). */
  workflowId: string;
  rootTaskId: string;
  requestedBy: ActorRef;
  /** Always ask a human to approve the plan before work starts. High-risk plans always ask. */
  requirePlanApproval?: boolean;
  maxReworkCycles?: number;
}

export interface AgentTaskWorkflowInput {
  tenantId: string;
  projectId: string;
  workflowId: string;
  taskId: string;
  agentSlug: string;
  needsWorkspace: boolean;
  requestedBy: ActorRef;
}

export interface ApprovalDecision {
  approvalId: string;
  decision: "granted" | "rejected";
  decidedBy: string;
  reason?: string;
}

export const approvalDecidedSignal = defineSignal<[ApprovalDecision]>("approvalDecided");
export const pauseSignal = defineSignal<[{ by: string }]>("pause");
export const resumeSignal = defineSignal<[{ by: string }]>("resume");
export const cancelSignal = defineSignal<[{ by: string; reason?: string }]>("cancel");

export type WorkflowPhase =
  | "starting"
  | "preparing"
  | "planning"
  | "awaiting_plan_approval"
  | "executing"
  | "verifying"
  | "security_review"
  | "awaiting_merge_approval"
  | "delivering"
  | "learning"
  | "completed"
  | "failed"
  | "rejected"
  | "cancelled";

export interface SubtaskView {
  id: string;
  title: string;
  role: string;
  riskLevel: RiskTier;
  status: string;
  attempts: number;
  reviewCycles: number;
  dependsOn: string[];
}

export interface WorkflowStatusView {
  phase: WorkflowPhase;
  paused: boolean;
  cancelled: boolean;
  pendingApprovals: string[];
  tasks: SubtaskView[];
  costUsd: number;
  pullRequest?: { status: string; url?: string; number?: number; branch: string };
  verification?: { status: string; passed: number; failed: number };
  error?: string;
}

export const statusQuery = defineQuery<WorkflowStatusView>("status");

export interface AgentTaskOutcome {
  runId: string;
  agentId: string;
  agentSlug: string;
  result: AgentResult;
  costUsd: number;
  pendingApprovals: string[];
  models: string[];
}

export interface PlannedSubtask {
  id: string;
  title: string;
  role: string;
  riskLevel: RiskTier;
  dependsOn: string[];
}

/** The worker implements these; workflows see only the signatures. */
export interface EngineeringActivities {
  startWorkflowRecord(input: {
    tenantId: string;
    workflowId: string;
    rootTaskId: string;
    temporalRunId: string;
  }): Promise<{
    title: string;
    riskLevel: RiskTier;
    hasRepository: boolean;
  }>;
  prepareWorkspace(input: {
    tenantId: string;
    projectId: string;
    workflowId: string;
    taskId: string;
  }): Promise<{ sandboxId: string; commitSha: string; branch: string }>;
  runAgentTask(input: {
    tenantId: string;
    projectId: string;
    workflowId: string;
    taskId: string;
    agentSlug: string;
    sandboxId: string | null;
    attempt: number;
    inputs: Array<{ label: string; content: string }>;
  }): Promise<AgentTaskOutcome>;
  createSubtasks(input: {
    tenantId: string;
    projectId: string;
    workflowId: string;
    parentTaskId: string;
    plan: AgentResult["plan"];
    createdBy: string;
  }): Promise<PlannedSubtask[]>;
  setTaskStatus(input: {
    tenantId: string;
    taskId: string;
    status: string;
    reason?: string;
    result?: AgentResult;
    agentId?: string;
  }): Promise<void>;
  setWorkflowStatus(input: {
    tenantId: string;
    workflowId: string;
    status: string;
    reason?: string;
  }): Promise<void>;
  requestApproval(input: {
    tenantId: string;
    projectId: string;
    workflowId: string;
    taskId: string;
    action: string;
    risk: RiskTier;
    summary: string;
    detail: { diff?: string; plan?: string; evidence?: unknown[]; risks?: string[]; rollback?: string };
    requestedBy: ActorRef;
  }): Promise<{ approvalId: string }>;
  getApprovalStatus(input: {
    tenantId: string;
    approvalId: string;
  }): Promise<{ status: string; decidedBy: string | null; reason: string | null }>;
  runVerification(input: {
    tenantId: string;
    projectId: string;
    workflowId: string;
    taskId: string;
    sandboxId: string;
  }): Promise<{
    status: "passed" | "failed" | "error" | "skipped";
    passed: number;
    failed: number;
    testRunId: string | null;
    files: string[];
    diff: string;
  }>;
  openPullRequest(input: {
    tenantId: string;
    projectId: string;
    workflowId: string;
    taskId: string;
    sandboxId: string;
    title: string;
    body: string;
  }): Promise<{
    status: string;
    url?: string;
    number?: number;
    branch: string;
    headSha: string;
  }>;
  recordLearning(input: {
    tenantId: string;
    projectId: string;
    workflowId: string;
    rootTaskId: string;
    outcome: string;
    summary: string;
    evidence: Array<{ kind: string; ref: string }>;
  }): Promise<void>;
  finishWorkflow(input: {
    tenantId: string;
    workflowId: string;
    rootTaskId: string;
    status: "completed" | "failed" | "cancelled" | "rejected";
    reason: string;
    actor: ActorRef;
  }): Promise<void>;
  destroyWorkspace(input: { tenantId: string; sandboxId: string }): Promise<void>;
}
