import type { NormalizedModelRequest } from "@forge/contracts";

export type PurposeCategory =
  | "documentation_lookup"
  | "explanation"
  | "summarization"
  | "classification"
  | "analysis"
  | "planning"
  | "code_generation"
  | "review"
  | "security_review"
  | "migration"
  | "deployment"
  | "destructive";

export interface CacheDecision {
  exact: boolean;
  semantic: boolean;
  ttlSeconds: number;
  /** Why the cache was bypassed, recorded with the request. */
  reason: string;
}

const CATEGORY_BY_PREFIX: Array<[RegExp, PurposeCategory]> = [
  [/^(destroy|delete|drop|wipe|purge)/, "destructive"],
  [/^(deploy|release|rollout)/, "deployment"],
  [/^(migration|schema_change)/, "migration"],
  [/^(security|vulnerability|threat|pentest)/, "security_review"],
  [/^(implement|patch|code|fix|refactor|generate_code)/, "code_generation"],
  [/^(review|qa|verify)/, "review"],
  [/^(plan|decompose|design|architect)/, "planning"],
  [/^(docs|documentation|lookup)/, "documentation_lookup"],
  [/^(explain)/, "explanation"],
  [/^(summari[sz]e|summary)/, "summarization"],
  [/^(classify|extract|triage)/, "classification"],
];

export function categorise(purpose: string): PurposeCategory {
  const p = purpose.toLowerCase();
  return CATEGORY_BY_PREFIX.find(([re]) => re.test(p))?.[1] ?? "analysis";
}

/**
 * Cache only when safe. Semantic similarity is not proof of equivalent intent, so semantic reuse is
 * limited to explanatory work; patches reuse only on an exact key with a full context fingerprint;
 * security, migration, deployment and destructive work bypass the response cache entirely.
 */
export function decideCache(req: NormalizedModelRequest): CacheDecision {
  const policy = {
    exact: true,
    semantic: false,
    ttlSeconds: 3600,
    semanticThreshold: 0.95,
    ...req.cachePolicy,
  };
  const category = categorise(req.purpose);
  const off = (reason: string): CacheDecision => ({ exact: false, semantic: false, ttlSeconds: 0, reason });

  if (req.dataClassification === "restricted") return off("restricted data is never cached");
  if (category === "destructive" || category === "deployment" || category === "migration") {
    return off(`${category} instructions are never replayed from cache`);
  }
  if (category === "security_review") return off("security reviews are revalidated against current code");
  const hasTools = (req.tools?.length ?? 0) > 0;
  if ((category === "code_generation" || hasTools) && !req.contextFingerprint) {
    return off("code and tool-using steps need a context fingerprint to be reused");
  }
  const semanticAllowed =
    policy.semantic &&
    !hasTools &&
    (category === "documentation_lookup" || category === "explanation" || category === "summarization");
  return {
    exact: policy.exact,
    semantic: semanticAllowed,
    ttlSeconds: category === "code_generation" ? Math.min(policy.ttlSeconds, 3600) : policy.ttlSeconds,
    reason: policy.exact ? "eligible" : "agent cache policy disables exact caching",
  };
}
