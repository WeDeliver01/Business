import { z } from "zod";
import { newId } from "@forge/contracts";
import { recordEvent, testRuns, withTenant, type Database } from "@forge/database";
import { createHash } from "node:crypto";
import { parseTestOutput } from "../test-results.js";
import { defineTool, type ToolContext } from "../types.js";

const MAX_OUTPUT_CHARS = 40_000;

function clip(s: string): string {
  return s.length > MAX_OUTPUT_CHARS
    ? `[first ${s.length - MAX_OUTPUT_CHARS} chars omitted]\n${s.slice(-MAX_OUTPUT_CHARS)}`
    : s;
}

export const run = defineTool({
  policy: { name: "dev.run", family: "development", sideEffect: "workspace", baseRisk: "moderate" },
  description:
    "Run an allowed command in the isolated sandbox (no network by default). Shell chaining, redirection and substitution are refused.",
  args: z.object({
    command: z.string().min(1).max(2000),
    timeoutMs: z.number().int().min(1000).max(1_800_000).optional(),
  }),
  mutatesWorkspace: true,
  needsSandbox: true,
  async execute(ctx, args) {
    const r = await ctx.sandbox.exec(ctx.sandboxId!, args.command, { timeoutMs: args.timeoutMs });
    return {
      content: `exit ${r.exitCode}${r.timedOut ? " (timed out)" : ""} in ${r.durationMs}ms\n--- stdout\n${clip(r.stdout)}\n--- stderr\n${clip(r.stderr)}`,
      untrustedSource: "command-output",
      isError: r.exitCode !== 0,
      data: { exitCode: r.exitCode, timedOut: r.timedOut, durationMs: r.durationMs },
    };
  },
});

export interface TestRunRecord {
  id: string;
  status: "passed" | "failed" | "error";
  passed: number;
  failed: number;
  skipped: number;
  exitCode: number;
  durationMs: number;
  failures: Array<{ name: string; message: string }>;
  framework: string;
  output: string;
}

/** Runs the project's test command and records the result. Counting is deterministic, not model-read. */
export async function runProjectTests(
  db: Database,
  ctx: ToolContext,
  command?: string,
): Promise<TestRunRecord> {
  const cmd = command ?? ctx.project.testCommand;
  if (!cmd) throw new Error("The project has no test command configured");
  const info = await ctx.sandbox.info(ctx.sandboxId!);
  const r = await ctx.sandbox.exec(ctx.sandboxId!, cmd);
  const output = `${r.stdout}\n${r.stderr}`;
  const parsed = parseTestOutput(output, r.exitCode);
  const status = r.timedOut ? "error" : r.exitCode === 0 && parsed.failed === 0 ? "passed" : "failed";
  const record: TestRunRecord = {
    id: newId(),
    status,
    ...parsed,
    exitCode: r.exitCode,
    durationMs: r.durationMs,
    output,
  };
  const fingerprint = createHash("sha256")
    .update(`${info.image}|${info.driver}|${JSON.stringify(info.limits)}`)
    .digest("hex")
    .slice(0, 16);
  await withTenant(db, { tenantId: ctx.tenantId }, async (tx) => {
    await tx.insert(testRuns).values({
      id: record.id,
      tenantId: ctx.tenantId,
      projectId: ctx.project.id,
      taskId: ctx.taskId,
      workflowId: ctx.workflowId ?? null,
      commitSha: info.commitSha,
      command: cmd,
      runnerImage: info.image,
      environmentFingerprint: fingerprint,
      status,
      exitCode: r.exitCode,
      passed: parsed.passed,
      failed: parsed.failed,
      skipped: parsed.skipped,
      durationMs: r.durationMs,
      failures: parsed.failures.slice(0, 200),
    });
    await recordEvent(tx, ctx.tenantId, {
      eventType: "test.run.completed",
      actor: { type: "agent", id: ctx.agent.agentId, name: ctx.agent.name },
      projectId: ctx.project.id,
      workflowId: ctx.workflowId,
      taskId: ctx.taskId,
      data: {
        testRunId: record.id,
        status,
        passed: parsed.passed,
        failed: parsed.failed,
        skipped: parsed.skipped,
        framework: parsed.framework,
      },
    });
  });
  return record;
}

export function runTestsTool(db: Database) {
  return defineTool({
    policy: { name: "dev.run_tests", family: "development", sideEffect: "workspace", baseRisk: "low" },
    description:
      "Run the project's configured test command and get structured pass/fail counts and failing test names.",
    args: z.object({}),
    needsSandbox: true,
    mutatesWorkspace: false,
    async execute(ctx) {
      const r = await runProjectTests(db, ctx);
      const head = `${r.status.toUpperCase()}: ${r.passed} passed, ${r.failed} failed, ${r.skipped} skipped (${r.framework}, exit ${r.exitCode})`;
      const failing = r.failures.map((f) => `- ${f.name}${f.message ? `: ${f.message}` : ""}`).join("\n");
      return {
        content: `${head}${failing ? `\nFailing:\n${failing}` : ""}\n--- output (tail)\n${clip(r.output).slice(-8000)}`,
        untrustedSource: "test-output",
        isError: r.status !== "passed",
        data: { testRunId: r.id, status: r.status, passed: r.passed, failed: r.failed },
      };
    },
  });
}
