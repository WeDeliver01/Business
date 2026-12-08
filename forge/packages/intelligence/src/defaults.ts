import type { RoutingPolicyInput } from "@forge/contracts";

/**
 * Starting routing policies. Configuration, not code: they are copied into each tenant's
 * routing_policies table and edited there. Escalation moves up the tiers.
 */
export const DEFAULT_ROUTING: RoutingPolicyInput[] = [
  {
    name: "Routine classification and extraction",
    workloadClass: "routine",
    tiers: [
      { provider: "anthropic", model: "claude-haiku-5-5" },
      { provider: "anthropic", model: "claude-sonnet-5-5" },
    ],
    fallbacks: [],
  },
  {
    name: "Standard coding",
    workloadClass: "standard_coding",
    tiers: [
      { provider: "anthropic", model: "claude-sonnet-5-5" },
      { provider: "anthropic", model: "claude-opus-5-5" },
    ],
    fallbacks: [],
  },
  {
    name: "Complex architecture and hard debugging",
    workloadClass: "complex_reasoning",
    tiers: [{ provider: "anthropic", model: "claude-opus-5-5" }],
    fallbacks: [],
  },
  {
    name: "Security-sensitive analysis",
    workloadClass: "security_sensitive",
    tiers: [{ provider: "anthropic", model: "claude-opus-5-5" }],
    fallbacks: [],
  },
];

/** Used when no provider key is configured: every route goes to the labelled scripted provider. */
export const SCRIPTED_ROUTING: RoutingPolicyInput[] = DEFAULT_ROUTING.map((p) => ({
  ...p,
  name: `${p.name} (scripted demo)`,
  tiers: p.tiers.map((_t, i) => ({
    provider: "scripted",
    model: ["scripted-small", "scripted-medium", "scripted-large"][
      Math.min(i + (p.workloadClass === "routine" ? 0 : 1), 2)
    ]!,
  })),
}));
