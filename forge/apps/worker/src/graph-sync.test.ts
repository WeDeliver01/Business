import { describe, expect, it } from "vitest";
import { testsFor } from "./graph-sync.js";

describe("testsFor", () => {
  it("pairs source files with their tests by name across conventions", () => {
    const tests = [
      "test/summary.test.js",
      "src/summary.spec.ts",
      "pkg/summary_test.go",
      "tests/test_summary.py",
      "test/other.test.js",
    ];
    expect(testsFor("src/summary.js", tests)).toEqual(["test/summary.test.js"]);
    expect(testsFor("src/summary.ts", tests)).toEqual(["src/summary.spec.ts"]);
    expect(testsFor("pkg/summary.go", tests)).toEqual(["pkg/summary_test.go"]);
    expect(testsFor("app/summary.py", tests)).toEqual(["tests/test_summary.py"]);
    expect(testsFor("src/none.js", tests)).toEqual([]);
  });
});
