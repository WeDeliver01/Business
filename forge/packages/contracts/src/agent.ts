import { z } from "zod";
import { DataClassification, Department, PermissionLevel, WorkloadClass } from "./enums.js";

export const ModelPolicyRef = z.object({
  /** Workload class the router uses to pick a route from the active routing policy. */
  workloadClass: WorkloadClass,
  /** Optional provider preference; the router may ignore it if the policy forbids it. */
  preferredProvider: z.string().optional(),
  /** Allow escalation to the next tier when output fails validation or tests. */
  allowEscalation: z.boolean().default(true),
});
export type ModelPolicyRef = z.infer<typeof ModelPolicyRef>;

export const CachePolicy = z.object({
  exact: z.boolean().default(true),
  semantic: z.boolean().default(false),
  ttlSeconds: z.number().int().positive().default(3600),
  semanticThreshold: z.number().min(0).max(1).default(0.95),
});
export type CachePolicy = z.infer<typeof CachePolicy>;

export const MemoryPolicy = z.object({
  classes: z.array(z.string()).default(["project", "technical", "procedural", "episodic"]),
  maxRecords: z.number().int().positive().default(8),
  includeHypotheses: z.boolean().default(false),
});
export type MemoryPolicy = z.infer<typeof MemoryPolicy>;

export const AgentDefinitionInput = z.object({
  slug: z
    .string()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-]*$/),
  name: z.string().min(2).max(120),
  role: z.string().min(2).max(120),
  department: Department,
  description: z.string().max(2000).default(""),
  systemInstructions: z.string().min(20).max(20000),
  capabilities: z.array(z.string()).default([]),
  allowedTools: z.array(z.string()).default([]),
  deniedTools: z.array(z.string()).default([]),
  permissionLevel: PermissionLevel.default("observe"),
  modelPolicy: ModelPolicyRef,
  cachePolicy: CachePolicy.default({
    exact: true,
    semantic: false,
    ttlSeconds: 3600,
    semanticThreshold: 0.95,
  }),
  memoryPolicy: MemoryPolicy.default({
    classes: ["project", "technical", "procedural", "episodic"],
    maxRecords: 8,
    includeHypotheses: false,
  }),
  maxSteps: z.number().int().min(1).max(100).default(12),
  maxOutputTokens: z.number().int().min(256).max(128000).default(8000),
  maxCostUsd: z.number().positive().max(1000).default(2),
  timeoutSeconds: z.number().int().min(10).max(86400).default(900),
  concurrencyLimit: z.number().int().min(1).max(100).default(2),
  maxDataClassification: DataClassification.default("confidential"),
});
export type AgentDefinitionInput = z.infer<typeof AgentDefinitionInput>;

export const AgentDefinition = AgentDefinitionInput.extend({
  id: z.string(),
  tenantId: z.string(),
  version: z.number().int().positive(),
  status: z.enum(["active", "draft", "retired"]),
  createdAt: z.string(),
});
export type AgentDefinition = z.infer<typeof AgentDefinition>;
