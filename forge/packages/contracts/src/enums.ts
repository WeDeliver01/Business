import { z } from "zod";

/** Agent authority levels from the operating model: each level includes the ones before it. */
export const PermissionLevel = z.enum(["observe", "experiment", "propose", "execute"]);
export type PermissionLevel = z.infer<typeof PermissionLevel>;
export const PERMISSION_RANK: Record<PermissionLevel, number> = {
  observe: 1,
  experiment: 2,
  propose: 3,
  execute: 4,
};

export const RiskTier = z.enum(["low", "moderate", "high", "critical"]);
export type RiskTier = z.infer<typeof RiskTier>;
export const RISK_RANK: Record<RiskTier, number> = { low: 1, moderate: 2, high: 3, critical: 4 };

export const DataClassification = z.enum(["public", "internal", "confidential", "restricted"]);
export type DataClassification = z.infer<typeof DataClassification>;
export const CLASSIFICATION_RANK: Record<DataClassification, number> = {
  public: 1,
  internal: 2,
  confidential: 3,
  restricted: 4,
};

export const TaskStatus = z.enum([
  "draft",
  "ready",
  "queued",
  "running",
  "waiting_for_tool",
  "waiting_for_human",
  "blocked",
  "review",
  "completed",
  "failed",
  "cancelled",
]);
export type TaskStatus = z.infer<typeof TaskStatus>;
export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ["completed", "failed", "cancelled"];

export const AgentState = z.enum([
  "available",
  "assigned",
  "running",
  "waiting_for_input",
  "blocked",
  "failed",
  "paused",
  "retired",
]);
export type AgentState = z.infer<typeof AgentState>;

export const Department = z.enum(["leadership", "engineering", "quality", "research"]);
export type Department = z.infer<typeof Department>;

export const MemoryClass = z.enum([
  "working",
  "project",
  "episodic",
  "technical",
  "experimental",
  "procedural",
]);
export type MemoryClass = z.infer<typeof MemoryClass>;

/** Unverified model claims are stored as hypotheses until corroborated by evidence. */
export const MemoryStatus = z.enum(["hypothesis", "verified", "superseded", "rejected"]);
export type MemoryStatus = z.infer<typeof MemoryStatus>;

export const WorkloadClass = z.enum([
  "deterministic",
  "routine",
  "standard_coding",
  "complex_reasoning",
  "security_sensitive",
]);
export type WorkloadClass = z.infer<typeof WorkloadClass>;

export const CacheType = z.enum(["exact", "semantic", "tool", "embedding", "provider_prompt"]);
export type CacheType = z.infer<typeof CacheType>;

export const ApprovalStatus = z.enum(["pending", "granted", "rejected", "expired", "cancelled"]);
export type ApprovalStatus = z.infer<typeof ApprovalStatus>;

export const UserRole = z.enum(["owner", "admin", "engineer", "reviewer", "viewer"]);
export type UserRole = z.infer<typeof UserRole>;

export const DefectSeverity = z.enum(["low", "medium", "high", "critical"]);
export type DefectSeverity = z.infer<typeof DefectSeverity>;
