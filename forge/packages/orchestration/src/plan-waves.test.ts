import { describe, expect, it } from "vitest";
import { isWriter, planWaves } from "./plan-waves.js";

const t = (id: string, role: string, dependsOn: string[] = []) => ({
  id,
  title: id,
  role,
  riskLevel: "moderate" as const,
  dependsOn,
});

describe("plan waves", () => {
  it("groups by dependency depth", () => {
    const waves = planWaves([
      t("a", "backend-engineer"),
      t("b", "frontend-engineer"),
      t("c", "qa-engineer", ["a", "b"]),
      t("d", "code-reviewer", ["c"]),
    ]);
    expect(waves.map((w) => w.map((x) => x.id))).toEqual([["a", "b"], ["c"], ["d"]]);
  });
  it("detects cycles", () => {
    expect(() => planWaves([t("a", "x", ["b"]), t("b", "x", ["a"])])).toThrow(/cycle/);
  });
  it("knows which roles write", () => {
    expect(isWriter("backend-engineer")).toBe(true);
    expect(isWriter("code-reviewer")).toBe(false);
  });
});
