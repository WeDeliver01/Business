import { describe, expect, it } from "vitest";
import { compareRoutingPolicies, estimatePolicy, simulateWorkforce } from "./index.js";

const plan = {
  seed: 42,
  iterations: 2000,
  roles: [
    { role: "backend-engineer", concurrency: 1 },
    { role: "qa-engineer", concurrency: 1 },
  ],
  tasks: [
    {
      id: "api",
      role: "backend-engineer",
      durationMinutes: { p50: 30, p90: 60 },
      costUsd: { mean: 0.4, sd: 0.1 },
    },
    {
      id: "ui",
      role: "backend-engineer",
      durationMinutes: { p50: 30, p90: 60 },
      costUsd: { mean: 0.3, sd: 0.1 },
    },
    {
      id: "verify",
      role: "qa-engineer",
      dependsOn: ["api", "ui"],
      durationMinutes: { p50: 10, p90: 20 },
      costUsd: { mean: 0.1 },
      approvalRequired: true,
    },
  ],
  humanApprovalMinutes: { p50: 30, p90: 120 },
  budgetUsd: 1.2,
};

describe("workforce simulation", () => {
  it("is reproducible from its seed", () => {
    expect(simulateWorkforce(plan)).toEqual(simulateWorkforce(plan));
    expect(simulateWorkforce({ ...plan, seed: 7 }).durationMinutes.p50).not.toBe(
      simulateWorkforce(plan).durationMinutes.p50,
    );
  });

  it("finds the constrained role and shows what more capacity buys", () => {
    const one = simulateWorkforce(plan);
    expect(one.bottleneckRole).toBe("backend-engineer");
    const two = simulateWorkforce({
      ...plan,
      roles: [
        { role: "backend-engineer", concurrency: 2 },
        { role: "qa-engineer", concurrency: 1 },
      ],
    });
    expect(two.durationMinutes.p50).toBeLessThan(one.durationMinutes.p50);
    expect(one.criticalPathFrequency.verify).toBe(1);
    expect(one.approvalWaitShare).toBeGreaterThan(0);
    expect(one.probabilityWithinBudget).toBeGreaterThan(0.3);
  });

  it("rejects cyclic plans", () => {
    expect(() =>
      simulateWorkforce({
        ...plan,
        tasks: [
          { ...plan.tasks[0]!, dependsOn: ["ui"] },
          { ...plan.tasks[1]!, dependsOn: ["api"] },
        ],
      }),
    ).toThrow(/cycle/);
  });
});

describe("routing what-if", () => {
  const haiku = {
    provider: "anthropic",
    model: "small",
    samples: 200,
    passRate: 0.6,
    meanCostUsd: 0.01,
    meanLatencyMs: 2000,
  };
  const sonnet = {
    provider: "anthropic",
    model: "medium",
    samples: 200,
    passRate: 0.9,
    meanCostUsd: 0.05,
    meanLatencyMs: 5000,
  };
  const opus = {
    provider: "anthropic",
    model: "large",
    samples: 10,
    passRate: 0.97,
    meanCostUsd: 0.2,
    meanLatencyMs: 9000,
  };

  it("charges failed attempts for the escalation", () => {
    const e = estimatePolicy([haiku, sonnet]);
    expect(e.expectedCostUsd).toBeCloseTo(0.01 + 0.4 * 0.05, 6);
    expect(e.successRate).toBeCloseTo(1 - 0.4 * 0.1, 4);
  });

  it("prefers the cheapest policy that keeps quality and flags thin evidence", () => {
    const ranked = compareRoutingPolicies(
      [
        { name: "medium-first", tiers: [sonnet, opus] },
        { name: "small-first", tiers: [haiku, sonnet, opus] },
        { name: "small-only", tiers: [haiku] },
      ],
      { minSuccessRate: 0.95 },
    );
    expect(ranked[0]!.name).toBe("small-first");
    expect(ranked.at(-1)!.name).toBe("small-only");
    expect(ranked[0]!.estimate.lowConfidence).toBe(true);
  });
});
