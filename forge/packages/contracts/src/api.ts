import { z } from "zod";
import { DataClassification, RiskTier, UserRole } from "./enums.js";

export const CreateProjectInput = z.object({
  slug: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string().min(2).max(120),
  description: z.string().max(4000).default(""),
  repositoryFullName: z
    .string()
    .regex(/^[\w.-]+\/[\w.-]+$/)
    .optional(),
  repositoryUrl: z.string().url().optional(),
  defaultBranch: z.string().default("main"),
  runtimeStack: z.array(z.string()).default([]),
  riskTier: RiskTier.default("moderate"),
  monthlyBudgetUsd: z.number().nonnegative().max(1_000_000).default(100),
  dataClassification: DataClassification.default("confidential"),
  testCommand: z.string().max(500).optional(),
  lintCommand: z.string().max(500).optional(),
  buildCommand: z.string().max(500).optional(),
  sensitivePaths: z.array(z.string()).default([]),
});
export type CreateProjectInput = z.infer<typeof CreateProjectInput>;

export const UpdateProjectInput = CreateProjectInput.partial().omit({ slug: true }).extend({
  version: z.number().int().positive(),
});
export type UpdateProjectInput = z.infer<typeof UpdateProjectInput>;

export const SignInInput = z.object({ email: z.string().email(), password: z.string().min(8).max(200) });
export type SignInInput = z.infer<typeof SignInInput>;

export const InviteMemberInput = z.object({
  email: z.string().email(),
  name: z.string().min(1).max(120),
  role: UserRole,
  password: z.string().min(12).max(200),
  projectIds: z.array(z.string()).default([]),
});
export type InviteMemberInput = z.infer<typeof InviteMemberInput>;

export const ApprovalDecisionInput = z.object({
  decision: z.enum(["granted", "rejected"]),
  reason: z.string().min(3).max(2000),
});
export type ApprovalDecisionInput = z.infer<typeof ApprovalDecisionInput>;

export const CreateResearchBriefInput = z.object({
  projectId: z.string(),
  question: z.string().min(10).max(4000),
  scope: z.string().max(4000).default(""),
  sourcesToInspect: z.array(z.string()).default([]),
  expectedOutput: z.string().max(2000).default("Findings with evidence and a recommendation"),
  confidenceStandard: z.enum(["low", "medium", "high"]).default("medium"),
  dueAt: z.string().datetime().optional(),
});
export type CreateResearchBriefInput = z.infer<typeof CreateResearchBriefInput>;

export const RecordSourceInput = z.object({
  title: z.string().min(1).max(500),
  publisher: z.string().max(200).default(""),
  url: z.string().url(),
  publishedAt: z.string().optional(),
  claimSupported: z.string().max(4000),
  quality: z.enum(["primary", "secondary", "unverified"]),
  limitations: z.string().max(2000).default(""),
});
export type RecordSourceInput = z.infer<typeof RecordSourceInput>;

export const RecordFindingInput = z.object({
  statement: z.string().min(3).max(4000),
  kind: z.enum(["fact", "interpretation", "assumption", "recommendation"]),
  confidence: z.number().min(0).max(1),
  sourceIds: z.array(z.string()).default([]),
  contradicts: z.array(z.string()).default([]),
});
export type RecordFindingInput = z.infer<typeof RecordFindingInput>;

export const CreateExperimentInput = z.object({
  projectId: z.string(),
  title: z.string().min(3).max(200),
  hypothesis: z.string().min(10).max(4000),
  control: z.string().min(1).max(4000),
  candidates: z.array(z.string().min(1)).min(1).max(10),
  metrics: z
    .array(
      z.object({
        name: z.string(),
        direction: z.enum(["lower_is_better", "higher_is_better"]),
        unit: z.string().default(""),
      }),
    )
    .min(1),
  acceptance: z.array(
    z.object({ metric: z.string(), minImprovementPct: z.number(), maxRegressionPct: z.number().default(0) }),
  ),
  stoppingCriteria: z.string().max(2000).default("All runs complete"),
  benchmark: z
    .object({ command: z.string().min(1).max(1000), repetitions: z.number().int().min(1).max(50).default(5) })
    .optional(),
});
export type CreateExperimentInput = z.infer<typeof CreateExperimentInput>;

export const RecordExperimentRunInput = z.object({
  variant: z.string(),
  metrics: z.record(z.string(), z.number()),
  environmentFingerprint: z.string().default(""),
  commitSha: z.string().default(""),
  notes: z.string().max(4000).default(""),
});
export type RecordExperimentRunInput = z.infer<typeof RecordExperimentRunInput>;

export const CreateDefectInput = z.object({
  projectId: z.string(),
  title: z.string().min(3).max(300),
  severity: z.enum(["low", "medium", "high", "critical"]),
  confidence: z.number().min(0).max(1).default(0.5),
  reproductionSteps: z.array(z.string()).min(1),
  affectedVersion: z.string().default(""),
  evidence: z
    .array(z.object({ kind: z.string(), ref: z.string(), detail: z.string().optional() }))
    .default([]),
  signalFingerprint: z.string().max(200).optional(),
});
export type CreateDefectInput = z.infer<typeof CreateDefectInput>;

export const RoutingRouteInput = z.object({
  provider: z.string(),
  model: z.string(),
  maxCostPerCallUsd: z.number().positive().optional(),
});

export const RoutingPolicyInput = z.object({
  name: z.string().min(3).max(120),
  workloadClass: z.enum([
    "deterministic",
    "routine",
    "standard_coding",
    "complex_reasoning",
    "security_sensitive",
  ]),
  /** Route by escalation tier: index 0 is the default, later entries are used on escalation. */
  tiers: z.array(RoutingRouteInput).min(1).max(6),
  /** Allowed fallbacks if a provider is unavailable. Empty means no silent fallback. */
  fallbacks: z.array(RoutingRouteInput).default([]),
  effectiveFrom: z.string().datetime().optional(),
  evaluationScore: z.number().min(0).max(1).optional(),
});
export type RoutingPolicyInput = z.infer<typeof RoutingPolicyInput>;

export const CreateMemoryInput = z.object({
  projectId: z.string().nullable(),
  memoryClass: z.enum(["working", "project", "episodic", "technical", "experimental", "procedural"]),
  title: z.string().min(3).max(300),
  content: z.string().min(1).max(50000),
  status: z.enum(["hypothesis", "verified"]).default("hypothesis"),
  confidence: z.number().min(0).max(1).default(0.5),
  sources: z
    .array(z.object({ kind: z.string(), ref: z.string(), retrievedAt: z.string().optional() }))
    .default([]),
  dataClassification: DataClassification.default("internal"),
  reviewBy: z.string().datetime().optional(),
  tags: z.array(z.string()).default([]),
});
export type CreateMemoryInput = z.infer<typeof CreateMemoryInput>;

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}
