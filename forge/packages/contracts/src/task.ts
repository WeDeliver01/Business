import { z } from "zod";
import { RiskTier, TaskStatus } from "./enums.js";

export const TaskBudget = z.object({
  maxUsd: z.number().nonnegative().max(10000),
  maxInputTokens: z.number().int().nonnegative().default(2_000_000),
  maxOutputTokens: z.number().int().nonnegative().default(200_000),
});
export type TaskBudget = z.infer<typeof TaskBudget>;

export const TaskKind = z.enum([
  "engineering",
  "investigation",
  "implementation",
  "review",
  "verification",
  "research",
  "experiment",
  "documentation",
]);
export type TaskKind = z.infer<typeof TaskKind>;

export const CreateTaskInput = z.object({
  projectId: z.string().min(1),
  title: z.string().min(3).max(200),
  objective: z.string().min(10).max(20000),
  kind: TaskKind.default("engineering"),
  acceptanceCriteria: z.array(z.string().min(3).max(1000)).min(1).max(30),
  riskLevel: RiskTier.default("moderate"),
  priority: z.number().int().min(1).max(5).default(3),
  budget: TaskBudget.default({ maxUsd: 5, maxInputTokens: 2_000_000, maxOutputTokens: 200_000 }),
  dueAt: z.string().datetime().optional(),
  contextRefs: z.array(z.string()).default([]),
  assignedAgentSlug: z.string().optional(),
  parentTaskId: z.string().optional(),
});
export type CreateTaskInput = z.infer<typeof CreateTaskInput>;

export const Task = z.object({
  id: z.string(),
  tenantId: z.string(),
  projectId: z.string(),
  parentTaskId: z.string().nullable(),
  workflowId: z.string().nullable(),
  title: z.string(),
  objective: z.string(),
  kind: TaskKind,
  acceptanceCriteria: z.array(z.string()),
  riskLevel: RiskTier,
  priority: z.number(),
  status: TaskStatus,
  assignedAgentId: z.string().nullable(),
  attempt: z.number(),
  budget: TaskBudget,
  spentUsd: z.number(),
  createdBy: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Task = z.infer<typeof Task>;

/** What an agent receives: a bounded description of one piece of work, never an open conversation. */
export const TaskEnvelope = z.object({
  tenantId: z.string(),
  projectId: z.string(),
  workflowId: z.string(),
  taskId: z.string(),
  title: z.string(),
  objective: z.string(),
  acceptanceCriteria: z.array(z.string()),
  riskLevel: RiskTier,
  /** Typed inputs from upstream steps (findings, plans, diffs), each with an artefact reference. */
  inputs: z.array(z.object({ label: z.string(), artefactId: z.string().optional(), content: z.string() })),
  workspaceId: z.string().optional(),
  repositoryRef: z
    .object({ fullName: z.string(), commitSha: z.string(), branch: z.string().optional() })
    .optional(),
  budget: TaskBudget,
});
export type TaskEnvelope = z.infer<typeof TaskEnvelope>;

export const Evidence = z.object({
  kind: z.enum(["file", "command", "test", "record", "url", "artefact"]),
  ref: z.string().min(1),
  detail: z.string().max(4000).optional(),
});
export type Evidence = z.infer<typeof Evidence>;

export const Finding = z.object({
  summary: z.string().min(3).max(4000),
  evidence: z.array(Evidence).default([]),
  confidence: z.number().min(0).max(1),
});
export type Finding = z.infer<typeof Finding>;

/** The typed result every agent must return. Invalid results are rejected by the runtime. */
export const AgentResult = z.object({
  outcome: z.enum(["completed", "blocked", "needs_input", "failed"]),
  summary: z.string().min(1).max(8000),
  findings: z.array(Finding).default([]),
  plan: z
    .array(
      z.object({
        title: z.string(),
        objective: z.string(),
        role: z.string(),
        acceptanceCriteria: z.array(z.string()).min(1),
        dependsOn: z.array(z.number().int().nonnegative()).default([]),
        riskLevel: RiskTier.default("moderate"),
      }),
    )
    .default([]),
  artefacts: z.array(z.object({ kind: z.string(), name: z.string(), content: z.string() })).default([]),
  blockers: z.array(z.string()).default([]),
  confidence: z.number().min(0).max(1),
  recommendedNextAction: z.string().max(2000).optional(),
  /** Review agents fill this in; the orchestrator, not the reviewer, decides acceptance. */
  verdict: z.enum(["approve", "request_changes", "reject"]).optional(),
});
export type AgentResult = z.infer<typeof AgentResult>;
