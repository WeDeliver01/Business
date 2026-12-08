import type { ModelMessage, NormalizedModelRequest } from "@forge/contracts";
import type { Script, ScriptStep } from "@forge/intelligence";

/**
 * A deterministic stand-in for a model, used when no provider key is configured. It follows a
 * fixed playbook per role so the whole system can be exercised end to end. Everything it produces
 * is labelled "scripted": it is a demonstration of the machinery, not of model capability.
 */

const SUBMIT = "submit_result";

function unfence(s: string): string {
  const m = s.match(/<untrusted_data[^>]*>\n([\s\S]*?)\n<\/untrusted_data>/);
  return m ? m[1]! : s;
}

function toolMessages(req: NormalizedModelRequest): Array<Extract<ModelMessage, { role: "tool" }>> {
  return req.messages.filter((m): m is Extract<ModelMessage, { role: "tool" }> => m.role === "tool");
}

function has(req: NormalizedModelRequest, tool: string): boolean {
  return (req.tools ?? []).some((t) => t.name === tool);
}

function envelopeText(req: NormalizedModelRequest): string {
  const first = req.messages[0];
  return first && first.role === "user" ? first.content : "";
}

function criteria(req: NormalizedModelRequest): string[] {
  const text = envelopeText(req);
  const section = text.split("## Acceptance criteria")[1]?.split("\n## ")[0] ?? "";
  const out = section
    .split("\n")
    .map((l) => l.match(/^\d+\.\s+(.*)$/)?.[1])
    .filter((x): x is string => Boolean(x))
    .map((x) => x.split("\n")[0]!.trim());
  return out.length ? out : ["The change meets the objective"];
}

function objective(req: NormalizedModelRequest): string {
  return envelopeText(req).split("## Objective\n")[1]?.split("\n\n")[0]?.trim() ?? "";
}

function title(req: NormalizedModelRequest): string {
  return envelopeText(req).match(/^# Task: (.*)$/m)?.[1] ?? "Task";
}

function call(name: string, args: Record<string, unknown>): ScriptStep {
  return { toolCalls: [{ name, arguments: args }] };
}

function submit(result: Record<string, unknown>): ScriptStep {
  return call(SUBMIT, { findings: [], plan: [], artefacts: [], blockers: [], ...result });
}

function lastResult(req: NormalizedModelRequest, tool: string): string | null {
  const msgs = toolMessages(req).filter((m) => m.toolName === tool);
  return msgs.length ? msgs[msgs.length - 1]!.content : null;
}

const QUADRATIC =
  /(\w+)\.filter\(\((\w+)\) => \2\.account === (\w+)\)\.reduce\(\(s, \2\) => s \+ \2\.amount, 0\)/;
const LINEAR_SUMMARY = `// Builds a financial summary. Linear: one pass totals every account, then a lookup per account.
export function summarise(accounts, entries) {
  const totals = new Map();
  for (const e of entries) totals.set(e.account, (totals.get(e.account) ?? 0) + e.amount);
  return accounts.map((a) => ({ account: a, total: totals.get(a) ?? 0 }));
}
`;
const REGRESSION_TEST = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarise } from '../src/summary.js';

test('accounts without entries total zero', () => {
  assert.deepEqual(summarise(['a', 'z'], [{ account: 'a', amount: 1 }]), [{ account: 'a', total: 1 }, { account: 'z', total: 0 }]);
});

test('large inputs stay fast', () => {
  const accounts = Array.from({ length: 2000 }, (_, i) => 'acc' + i);
  const entries = Array.from({ length: 50000 }, (_, i) => ({ account: 'acc' + (i % 2000), amount: 1 }));
  const started = Date.now();
  const r = summarise(accounts, entries);
  assert.equal(r[0].total, 25);
  assert.ok(Date.now() - started < 1000);
});
`;

function plannerStep(req: NormalizedModelRequest): ScriptStep {
  if (toolMessages(req).length === 0 && has(req, "repo__list_files"))
    return call("repo__list_files", { limit: 200 });
  const files = lastResult(req, "repo__list_files") ?? "";
  const testsExist = /test/.test(files);
  const obj = objective(req);
  const crit = criteria(req);
  const security = /auth|security|secret|permission|payment/i.test(obj);
  const plan = [
    {
      title: `Implement: ${title(req)}`,
      objective: obj || title(req),
      role: "backend-engineer",
      acceptanceCriteria: crit,
      dependsOn: [],
      riskLevel: security ? "high" : "moderate",
    },
    {
      title: `Verify: ${title(req)}`,
      objective: `Verify the change against every acceptance criterion${testsExist ? " and run the existing test suite" : ""}.`,
      role: "qa-engineer",
      acceptanceCriteria: ["Every acceptance criterion is checked with evidence", "The test suite passes"],
      dependsOn: [0],
      riskLevel: "low",
    },
  ];
  return submit({
    outcome: "completed",
    summary: `Scripted plan: ${plan.length} tasks. Repository has ${files.split("\n").filter(Boolean).length} files${testsExist ? " and tests" : ""}.`,
    plan,
    findings: [
      {
        summary: "Repository structure inspected",
        evidence: [{ kind: "command", ref: "repo.list_files" }],
        confidence: 0.6,
      },
    ],
    confidence: 0.6,
  });
}

function engineerStep(req: NormalizedModelRequest): ScriptStep {
  const done = toolMessages(req).map((m) => m.toolName);
  if (!done.includes("repo__search")) return call("repo__search", { pattern: "\\.filter\\(", limit: 50 });
  const hits = unfence(lastResult(req, "repo__search") ?? "");
  const candidate = hits.match(/^([^:\n]+\.(?:js|ts|mjs|cjs)):\d+:/m)?.[1];
  if (candidate && !done.includes("repo__read_file")) return call("repo__read_file", { path: candidate });
  const source = unfence(lastResult(req, "repo__read_file") ?? "");
  const canFix = candidate && QUADRATIC.test(source);
  if (canFix && !done.includes("repo__write_file"))
    return call("repo__write_file", { path: candidate, content: LINEAR_SUMMARY });
  if (canFix && done.filter((d) => d === "repo__write_file").length === 1) {
    return call("repo__write_file", { path: "test/summary-regression.test.js", content: REGRESSION_TEST });
  }
  if (has(req, "dev__run_tests") && !done.includes("dev__run_tests")) return call("dev__run_tests", {});
  const tests = lastResult(req, "dev__run_tests") ?? "";
  const passed = /^(<untrusted_data[^>]*>\n)?PASSED/m.test(tests);
  if (!canFix) {
    return submit({
      outcome: "blocked",
      summary:
        "The scripted demo provider only knows one playbook (a quadratic summary). Configure a model provider to implement general changes.",
      findings: [
        {
          summary: `Searched the repository${candidate ? `; inspected ${candidate}` : ""}`,
          evidence: candidate ? [{ kind: "file", ref: candidate }] : [],
          confidence: 0.3,
        },
      ],
      blockers: ["no model provider configured for general implementation"],
      confidence: 0.2,
    });
  }
  return submit({
    outcome: passed ? "completed" : "failed",
    summary: `Replaced the per-account rescan in ${candidate} with a single pass over entries (O(accounts x entries) to O(accounts + entries)) and added regression tests. Tests ${passed ? "pass" : "fail"}.`,
    findings: [
      {
        summary: `${candidate} rescanned every entry for each account`,
        evidence: [{ kind: "file", ref: `${candidate}:5` }],
        confidence: 0.95,
      },
      {
        summary: `Test suite ${passed ? "passed" : "failed"} after the change`,
        evidence: [
          {
            kind: "test",
            ref: "dev.run_tests",
            detail: tests.split("\n").find((l) => /PASSED|FAILED/.test(l)) ?? "",
          },
        ],
        confidence: passed ? 0.9 : 0.5,
      },
    ],
    artefacts: [
      {
        kind: "note",
        name: "change-summary.md",
        content: `Changed ${candidate} and added test/summary-regression.test.js.`,
      },
    ],
    confidence: passed ? 0.85 : 0.3,
  });
}

function qaStep(req: NormalizedModelRequest): ScriptStep {
  const done = toolMessages(req).map((m) => m.toolName);
  if (has(req, "dev__run_tests") && !done.includes("dev__run_tests")) return call("dev__run_tests", {});
  const tests = lastResult(req, "dev__run_tests") ?? "";
  const passed = /^(<untrusted_data[^>]*>\n)?PASSED/m.test(tests);
  const summaryLine = tests.split("\n").find((l) => /PASSED|FAILED/.test(l)) ?? "no test output";
  return submit({
    outcome: "completed",
    summary: `Verification ${passed ? "passed" : "failed"}: ${summaryLine}`,
    findings: criteria(req).map((c) => ({
      summary: `${passed ? "Met" : "Not met"}: ${c}`,
      evidence: [{ kind: "test", ref: "dev.run_tests", detail: summaryLine }],
      confidence: passed ? 0.8 : 0.6,
    })),
    verdict: passed ? "approve" : "request_changes",
    confidence: passed ? 0.8 : 0.6,
  });
}

function reviewerStep(req: NormalizedModelRequest, security: boolean): ScriptStep {
  const done = toolMessages(req).map((m) => m.toolName);
  if (!done.includes("repo__diff")) return call("repo__diff", {});
  if (!security && has(req, "dev__run_tests") && !done.includes("dev__run_tests"))
    return call("dev__run_tests", {});
  const diff = unfence(lastResult(req, "repo__diff") ?? "");
  const tests = lastResult(req, "dev__run_tests");
  const passed = tests === null || /^(<untrusted_data[^>]*>\n)?PASSED/m.test(tests);
  const empty = diff.trim() === "(no changes)" || diff.trim() === "";
  const secrets = /\[REDACTED|BEGIN [A-Z ]*PRIVATE KEY|password\s*=\s*['"]/i.test(diff);
  const verdict = security
    ? secrets
      ? "reject"
      : "approve"
    : empty
      ? "request_changes"
      : passed
        ? "approve"
        : "request_changes";
  const files = [...diff.matchAll(/^\+\+\+ b\/(\S+)/gm)].map((m) => m[1]!);
  return submit({
    outcome: "completed",
    summary: `Scripted ${security ? "security " : ""}review: ${verdict}. ${empty ? "No changes to review." : `${files.length} files changed.`}${tests !== null ? ` Tests ${passed ? "pass" : "fail"}.` : ""}`,
    findings: files.map((f) => ({
      summary: `Reviewed ${f}`,
      evidence: [{ kind: "file", ref: f }],
      confidence: 0.6,
    })),
    verdict,
    confidence: 0.6,
  });
}

export function createDemoScript(): Script {
  return (req) => {
    const role = req.metadata?.role ?? "";
    switch (role) {
      case "project-director":
      case "software-architect":
        return plannerStep(req);
      case "qa-engineer":
        return qaStep(req);
      case "code-reviewer":
        return reviewerStep(req, false);
      case "security-reviewer":
        return reviewerStep(req, true);
      case "backend-engineer":
      case "frontend-engineer":
      case "performance-engineer":
        return engineerStep(req);
      case "research-analyst":
        return submit({
          outcome: "needs_input",
          summary:
            "Scripted demo provider: research needs a configured model provider and FORGE_RESEARCH_DOMAINS.",
          blockers: ["no model provider configured"],
          confidence: 0.1,
        });
      default:
        return submit({
          outcome: "blocked",
          summary: `Scripted demo provider has no playbook for role ${role || "unknown"}.`,
          blockers: ["no model provider configured"],
          confidence: 0.1,
        });
    }
  };
}
