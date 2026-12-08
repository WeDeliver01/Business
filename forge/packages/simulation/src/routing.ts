/**
 * What-if analysis for routing policies, from measured history: for each tier, how often its
 * output passed validation and what a call cost. Escalation means a failed attempt pays for the
 * next tier as well, so a cheap model with a low pass rate can cost more than a strong one.
 */
export interface TierStats {
  provider: string;
  model: string;
  samples: number;
  passRate: number;
  meanCostUsd: number;
  meanLatencyMs: number;
}

export interface PolicyEstimate {
  tiers: string[];
  expectedCostUsd: number;
  expectedLatencyMs: number;
  /** Probability some tier produces a passing result. */
  successRate: number;
  /** Fraction of tasks that end on each tier. */
  tierShare: Record<string, number>;
  lowConfidence: boolean;
}

export function estimatePolicy(tiers: TierStats[], minSamples = 30): PolicyEstimate {
  let reach = 1;
  let cost = 0;
  let latency = 0;
  const share: Record<string, number> = {};
  for (const t of tiers) {
    cost += reach * t.meanCostUsd;
    latency += reach * t.meanLatencyMs;
    share[`${t.provider}/${t.model}`] = reach * t.passRate;
    reach *= 1 - t.passRate;
  }
  const round = (x: number, d = 6) => Math.round(x * 10 ** d) / 10 ** d;
  return {
    tiers: tiers.map((t) => `${t.provider}/${t.model}`),
    expectedCostUsd: round(cost),
    expectedLatencyMs: Math.round(latency),
    successRate: round(1 - reach, 4),
    tierShare: Object.fromEntries(Object.entries(share).map(([k, v]) => [k, round(v, 4)])),
    lowConfidence: tiers.some((t) => t.samples < minSamples),
  };
}

/** Ranks candidate tier orderings: cheapest first among those that keep quality. */
export function compareRoutingPolicies(
  candidates: Array<{ name: string; tiers: TierStats[] }>,
  opts: { minSuccessRate: number; minSamples?: number },
): Array<{ name: string; estimate: PolicyEstimate; meetsQuality: boolean }> {
  return candidates
    .map((c) => {
      const estimate = estimatePolicy(c.tiers, opts.minSamples);
      return { name: c.name, estimate, meetsQuality: estimate.successRate >= opts.minSuccessRate };
    })
    .sort(
      (a, b) =>
        Number(b.meetsQuality) - Number(a.meetsQuality) ||
        a.estimate.expectedCostUsd - b.estimate.expectedCostUsd,
    );
}
