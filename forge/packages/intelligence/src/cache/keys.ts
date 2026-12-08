import { createHash } from "node:crypto";
import type { NormalizedModelRequest } from "@forge/contracts";

/** JSON with sorted keys, so semantically identical objects hash identically. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * The exact-cache key covers everything the answer depends on: tenant and project, provider and
 * model, agent and prompt versions, instructions, context, tools, schema, messages, the context
 * fingerprint (commit SHA, permission scope) and the data classification. Change any and the key changes.
 */
export function exactCacheKey(req: NormalizedModelRequest, provider: string, model: string): string {
  const material = canonicalJson({
    tenant: req.tenantId,
    project: req.projectId,
    provider,
    model,
    agent: req.agentId ?? null,
    agentVersion: req.agentVersion ?? null,
    promptVersion: req.promptVersion ?? null,
    system: sha256(req.systemInstructions),
    stableContext: req.stableContext ? sha256(req.stableContext) : null,
    tools: req.tools ?? [],
    schema: req.responseSchema ?? null,
    messages: req.messages,
    fingerprint: req.contextFingerprint ?? null,
    classification: req.dataClassification,
    maxOutputTokens: req.maxOutputTokens,
  });
  return `forge:cache:${req.tenantId}:${req.projectId}:exact:${sha256(material)}`;
}

/** Semantic entries only match within the same tenant, project, purpose, agent version, model and classification. */
export function semanticScopeKey(req: NormalizedModelRequest, provider: string, model: string): string {
  return sha256(
    canonicalJson({
      purpose: req.purpose,
      agent: req.agentId ?? null,
      agentVersion: req.agentVersion ?? null,
      promptVersion: req.promptVersion ?? null,
      provider,
      model,
      classification: req.dataClassification,
      schema: req.responseSchema?.name ?? null,
      fingerprint: req.contextFingerprint ?? null,
    }),
  );
}

export function lockKey(tenantId: string, projectId: string, resource: string): string {
  return `forge:lock:${tenantId}:${projectId}:${sha256(resource).slice(0, 32)}`;
}
