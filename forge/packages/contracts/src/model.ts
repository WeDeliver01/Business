import { z } from "zod";
import { type CachePolicy } from "./agent.js";
import { type DataClassification, type WorkloadClass } from "./enums.js";

export const ModelMessage = z.discriminatedUnion("role", [
  z.object({ role: z.literal("user"), content: z.string() }),
  z.object({ role: z.literal("assistant"), content: z.string(), toolCalls: z.array(z.any()).optional() }),
  z.object({
    role: z.literal("tool"),
    toolCallId: z.string(),
    toolName: z.string(),
    content: z.string(),
    isError: z.boolean().default(false),
  }),
]);
export type ModelMessage = z.infer<typeof ModelMessage>;

export interface ModelToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the tool arguments. */
  inputSchema: Record<string, unknown>;
}

export interface ModelToolCall {
  id: string;
  name: string;
  arguments: unknown;
}

export interface NormalizedModelRequest {
  requestId: string;
  tenantId: string;
  projectId: string;
  workflowId?: string;
  taskId?: string;
  agentId?: string;
  agentVersion?: number;
  promptVersion?: string;
  purpose: string;
  workloadClass: WorkloadClass;
  preferredProvider?: string;
  preferredModel?: string;
  /** Stable instructions first: they form the cacheable prefix. */
  systemInstructions: string;
  /** Project context that changes rarely (architecture, conventions): second cache breakpoint. */
  stableContext?: string;
  messages: ModelMessage[];
  tools?: ModelToolSpec[];
  /** When set, the provider is asked for JSON matching this schema and the gateway validates it. */
  responseSchema?: { name: string; schema: Record<string, unknown> };
  maxOutputTokens: number;
  timeoutMs?: number;
  cachePolicy?: Partial<z.infer<typeof CachePolicy>>;
  dataClassification: DataClassification;
  /** Fingerprint of everything outside the prompt that the answer depends on (commit SHA, permissions). */
  contextFingerprint?: string;
  /** Escalation tier requested by the caller after a failed attempt (0 is the default route). */
  escalationLevel?: number;
  metadata?: Record<string, string>;
}

export interface ModelUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "refusal" | "error" | "other";

export interface NormalizedModelResponse {
  requestId: string;
  provider: string;
  model: string;
  text: string;
  toolCalls: ModelToolCall[];
  /** Parsed JSON when a response schema was supplied and the output validated. */
  structured?: unknown;
  stopReason: StopReason;
  usage: ModelUsage;
  costUsd: number | null;
  pricingVersion: string | null;
  latencyMs: number;
  cache: { hit: boolean; type?: "exact" | "semantic"; similarity?: number; ageSeconds?: number };
  routeId: string;
  attempts: number;
}

export interface ProviderCapabilities {
  provider: string;
  toolUse: boolean;
  structuredOutput: boolean;
  promptCaching: boolean;
  streaming: boolean;
  embeddings: boolean;
}

export interface ProviderHealth {
  provider: string;
  healthy: boolean;
  circuit: "closed" | "open" | "half_open";
  detail?: string;
}
