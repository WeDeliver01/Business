export interface ParsedTestResult {
  framework: string;
  passed: number;
  failed: number;
  skipped: number;
  failures: Array<{ name: string; message: string }>;
}

/**
 * Reads test runner output deterministically. Tools before tokens: a model is only asked to
 * interpret failures, never to count them.
 */
export function parseTestOutput(output: string, exitCode: number): ParsedTestResult {
  const text = output.replace(/\u001b\[[0-9;]*m/g, "");
  const num = (re: RegExp) => {
    const m = text.match(re);
    return m ? Number(m[1]) : 0;
  };
  const failures: ParsedTestResult["failures"] = [];

  // node --test (TAP reporter or spec reporter summary)
  if (/^# (pass|tests) \d+/m.test(text) || /^ℹ (pass|tests) \d+/m.test(text)) {
    for (const m of text.matchAll(/^not ok \d+ - (.+)$/gm))
      failures.push({ name: m[1]!.trim(), message: "" });
    for (const m of text.matchAll(/^✖ (.+?) \(\d/gm))
      if (!failures.some((f) => f.name === m[1])) failures.push({ name: m[1]!.trim(), message: "" });
    return {
      framework: "node:test",
      passed: num(/^[#ℹ] pass (\d+)/m),
      failed: num(/^[#ℹ] fail (\d+)/m),
      skipped: num(/^[#ℹ] skipped (\d+)/m) + num(/^[#ℹ] todo (\d+)/m),
      failures: failures.filter((f) => !/^\(?(test|subtest)/.test(f.name)),
    };
  }
  // vitest
  const vitest = text.match(/Tests\s+(.+?)\s*\(\d+\)/);
  if (vitest) {
    const line = vitest[1]!;
    for (const m of text.matchAll(/^\s*(?:FAIL|×)\s+(.+?)(?:\s+\d+ms)?$/gm))
      failures.push({ name: m[1]!.trim(), message: "" });
    return {
      framework: "vitest",
      passed: Number(line.match(/(\d+) passed/)?.[1] ?? 0),
      failed: Number(line.match(/(\d+) failed/)?.[1] ?? 0),
      skipped: Number(line.match(/(\d+) skipped/)?.[1] ?? 0),
      failures,
    };
  }
  // jest
  const jest = text.match(/^Tests:\s+(.+)$/m);
  if (jest) {
    for (const m of text.matchAll(/^\s*● (.+)$/gm)) failures.push({ name: m[1]!.trim(), message: "" });
    return {
      framework: "jest",
      passed: Number(jest[1]!.match(/(\d+) passed/)?.[1] ?? 0),
      failed: Number(jest[1]!.match(/(\d+) failed/)?.[1] ?? 0),
      skipped: Number(jest[1]!.match(/(\d+) skipped/)?.[1] ?? 0),
      failures,
    };
  }
  // pytest
  const pytest = text.match(/^=+ (.*?(?:passed|failed|error).*?) in [\d.]+s/m);
  if (pytest) {
    for (const m of text.matchAll(/^FAILED (\S+)(?: - (.*))?$/gm))
      failures.push({ name: m[1]!, message: m[2] ?? "" });
    return {
      framework: "pytest",
      passed: Number(pytest[1]!.match(/(\d+) passed/)?.[1] ?? 0),
      failed:
        Number(pytest[1]!.match(/(\d+) failed/)?.[1] ?? 0) +
        Number(pytest[1]!.match(/(\d+) error/)?.[1] ?? 0),
      skipped: Number(pytest[1]!.match(/(\d+) skipped/)?.[1] ?? 0),
      failures,
    };
  }
  // go test
  if (/^(ok|FAIL|---)\s/m.test(text)) {
    for (const m of text.matchAll(/^--- FAIL: (\S+)/gm)) failures.push({ name: m[1]!, message: "" });
    return {
      framework: "go",
      passed: (text.match(/^--- PASS:/gm) ?? []).length + (text.match(/^ok\s/gm) ?? []).length,
      failed: failures.length || (text.match(/^FAIL\s/gm) ?? []).length,
      skipped: (text.match(/^--- SKIP:/gm) ?? []).length,
      failures,
    };
  }
  return {
    framework: "unknown",
    passed: exitCode === 0 ? 1 : 0,
    failed: exitCode === 0 ? 0 : 1,
    skipped: 0,
    failures: exitCode === 0 ? [] : [{ name: "command", message: `exit code ${exitCode}` }],
  };
}
