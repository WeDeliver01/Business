import type { NormalizedModelRequest, WorkloadClass } from "@forge/contracts";
import { ModelError } from "./errors.js";
import type { RouteOptions } from "./providers/types.js";

export interface RouteTarget {
  provider: string;
  model: string;
  maxCostPerCallUsd?: number;
  options?: RouteOptions;
}

export interface RoutingPolicy {
  id: string;
  name: string;
  workloadClass: WorkloadClass;
  tiers: RouteTarget[];
  fallbacks: RouteTarget[];
  effectiveFrom: Date;
}

export interface ResolvedRoute {
  routeId: string;
  policyId: string;
  target: RouteTarget;
  tier: number;
  isFallback: boolean;
}

export interface ProviderAvailability {
  isAvailable(provider: string): boolean;
  isConfigured(provider: string): boolean;
}

/**
 * Picks a provider and model from configuration, never from code. The tier is the request's
 * escalation level; fallbacks are used only when the policy lists them, and never for
 * security-sensitive work, which waits rather than silently changing model.
 */
export function resolveRoute(
  req: NormalizedModelRequest,
  policies: RoutingPolicy[],
  availability: ProviderAvailability,
  now = new Date(),
): ResolvedRoute {
  if (req.workloadClass === "deterministic") {
    throw new ModelError("no_route", "Deterministic work is done by tools, not models");
  }
  const policy = policies
    .filter((p) => p.workloadClass === req.workloadClass && p.effectiveFrom <= now)
    .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0];
  if (!policy) throw new ModelError("no_route", `No routing policy for ${req.workloadClass}`);
  const level = req.escalationLevel ?? 0;
  if (level >= policy.tiers.length) {
    throw new ModelError("escalation_exhausted", `No tier ${level} in policy ${policy.name}`);
  }
  let tier = level;
  let target = policy.tiers[level]!;
  if (req.preferredModel || req.preferredProvider) {
    const idx = policy.tiers.findIndex(
      (t, i) =>
        i >= level &&
        (!req.preferredModel || t.model === req.preferredModel) &&
        (!req.preferredProvider || t.provider === req.preferredProvider),
    );
    if (idx >= 0) {
      tier = idx;
      target = policy.tiers[idx]!;
    }
  }
  if (availability.isConfigured(target.provider) && availability.isAvailable(target.provider)) {
    return { routeId: `${policy.id}:${tier}`, policyId: policy.id, target, tier, isFallback: false };
  }
  if (req.workloadClass !== "security_sensitive") {
    const fb = policy.fallbacks.findIndex(
      (f) => availability.isConfigured(f.provider) && availability.isAvailable(f.provider),
    );
    if (fb >= 0) {
      return {
        routeId: `${policy.id}:fb${fb}`,
        policyId: policy.id,
        target: policy.fallbacks[fb]!,
        tier,
        isFallback: true,
      };
    }
  }
  const reason = availability.isConfigured(target.provider) ? "circuit_open" : "no_route";
  throw new ModelError(
    reason,
    `Provider ${target.provider} is not available for ${req.workloadClass} work`,
    target.provider,
  );
}
