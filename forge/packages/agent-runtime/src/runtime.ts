import { z } from "zod";
import {
  AgentResult,
  newId,
  type Actor,
  type AgentDefinition,
  type ModelMessage,
  type ModelToolSpec,
  type TaskEnvelope,
} from "@forge/contracts";
import { agentRuns, eq, recordEvent, withTenant, type Database } from "@forge/database";
import { BudgetExceededError, ModelError, type IntelligenceGateway } from "@forge/intelligence";
import { buildContextPackage, type MemoryService } from "@forge/memory";
import { UNTRUSTED_DATA_RULE } from "@forge/policy";
import type { ToolContext, ToolGateway, ToolRegistry } from "@forge/tools";

export const SUBMIT_TOOL = "submit_result";

export interface RunAgentInput {
  agent: AgentDefinition;
  envelope: TaskEnvelope;
  toolContext: ToolContext;
  /** Increments for each new run of the same agent on the same task (rework). */
  attempt?: number;
  /** Stable project context (profile, conventions). Retrieved memory is appended. */
  projectContext?: string;
  purpose?: string;
  signal?: AbortSignal;
  correlationId?: string;
}

export interface RunAgentOutput {
  runId: string;
  result: AgentResult;
  steps: number;
  toolCalls: number;
  costUsd: number;
  inputTokens: number;
  outputTokens: number;
  models: string[];
  escalationLevel: number;
  pendingApprovals: string[];
  memoryIds: string[];
}

function submitSpec(): ModelToolSpec {
  const schema = z.toJSONSchema(AgentResult, { io: "input" }) as Record<string, unknown>;
  delete schema.$schema;
  return {
    name: SUBMIT_TOOL,
    description:
      "Finish the task. Call exactly once with your complete typed result: outcome, summary, findings with evidence, plan (planning roles), verdict (review roles), blockers and confidence.",
    inputSchema: schema,
  };
}

export function renderEnvelope(e: TaskEnvelope): string {
  const lines = [
    `# Task: ${e.title}`,
    `Task id: ${e.taskId}`,
    `Risk: ${e.riskLevel}`,
    "",
    "## Objective",
    e.objective,
    "",
    "## Acceptance criteria",
    ...e.acceptanceCriteria.map((c, i) => `${i + 1}. ${c}`),
  ];
  if (e.repositoryRef)
    lines.push(
      "",
      `Repository: ${e.repositoryRef.fullName} at ${e.repositoryRef.commitSha}${e.repositoryRef.branch ? ` on ${e.repositoryRef.branch}` : ""}`,
    );
  if (e.inputs.length) {
    lines.push("", "## Inputs from earlier steps");
    for (const i of e.inputs)
      lines.push(
        `### ${i.label}${i.artefactId ? ` (artefact ${i.artefactId})` : ""}`,
        i.content.slice(0, 20_000),
      );
  }
  lines.push("", `Budget: up to $${e.budget.maxUsd.toFixed(2)} for this task.`);
  return lines.join("\n");
}

function validateResult(
  agent: AgentDefinition,
  raw: unknown,
): { ok: true; value: AgentResult } | { ok: false; problem: string } {
  const parsed = AgentResult.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      problem: parsed.error.issues
        .slice(0, 8)
        .map((i) => `${i.path.join(".") || "result"}: ${i.message}`)
        .join("; "),
    };
  }
  const r = parsed.data;
  if (agent.role === "project-director" && r.outcome === "completed") {
    if (r.plan.length === 0)
      return { ok: false, problem: "plan: a completed planning result needs at least one task" };
    const bad = r.plan.findIndex((t, i) => t.dependsOn.some((d) => d >= i));
    if (bad >= 0)
      return { ok: false, problem: `plan.${bad}.dependsOn: tasks may only depend on earlier tasks` };
  }
  if (
    (agent.role === "code-reviewer" || agent.role === "security-reviewer") &&
    r.outcome === "completed" &&
    !r.verdict
  ) {
    return { ok: false, problem: "verdict: a completed review needs a verdict" };
  }
  return { ok: true, value: r };
}

/**
 * Runs one agent on one bounded task. The loop is the runtime's, not the model's: step and budget
 * limits, tool policy, output validation and escalation are enforced here.
 */
export class AgentRuntime {
  constructor(
    private readonly db: Database,
    private readonly intelligence: IntelligenceGateway,
    private readonly tools: ToolGateway,
    private readonly registry: ToolRegistry,
    private readonly memory?: MemoryService,
  ) {}

  async run(input: RunAgentInput): Promise<RunAgentOutput> {
    const { agent, envelope, toolContext } = input;
    const attempt = input.attempt ?? 0;
    const runId = newId();
    const actor: Actor = { type: "agent", id: agent.id, name: agent.name };
    const scope = {
      projectId: envelope.projectId,
      workflowId: envelope.workflowId,
      taskId: envelope.taskId,
      correlationId: input.correlationId,
    };

    await withTenant(this.db, { tenantId: envelope.tenantId }, async (tx) => {
      await tx.insert(agentRuns).values({
        id: runId,
        tenantId: envelope.tenantId,
        projectId: envelope.projectId,
        workflowId: envelope.workflowId,
        taskId: envelope.taskId,
        agentId: agent.id,
        agentVersion: agent.version,
        status: "running",
      });
      await recordEvent(tx, envelope.tenantId, {
        eventType: "agent.started",
        actor,
        ...scope,
        data: { runId, agent: agent.slug, version: agent.version, attempt },
      });
    });

    // Memory: retrieved once per run, cited by id, fenced as data.
    let memoryIds: string[] = [];
    let memoryPackage = "";
    if (this.memory) {
      const records = await this.memory
        .retrieve({
          tenantId: envelope.tenantId,
          projectId: envelope.projectId,
          query: `${envelope.title}\n${envelope.objective}`,
          classes: agent.memoryPolicy.classes,
          maxRecords: agent.memoryPolicy.maxRecords,
          includeHypotheses: agent.memoryPolicy.includeHypotheses,
          maxClassification: agent.maxDataClassification,
          taskId: envelope.taskId,
          agentId: agent.id,
        })
        .catch(() => []);
      memoryIds = records.map((r) => r.id);
      memoryPackage = records.length ? buildContextPackage(records) : "";
    }

    const tools = [...this.registry.specsFor(agent.allowedTools, agent.deniedTools), submitSpec()];
    const systemInstructions = `${agent.systemInstructions}\n\n${UNTRUSTED_DATA_RULE}`;
    const stableContext =
      [input.projectContext, memoryPackage && `## Relevant memory\n${memoryPackage}`]
        .filter(Boolean)
        .join("\n\n") || undefined;
    const messages: ModelMessage[] = [{ role: "user", content: renderEnvelope(envelope) }];

    const out: RunAgentOutput = {
      runId,
      result: {
        outcome: "failed",
        summary: "",
        findings: [],
        plan: [],
        artefacts: [],
        blockers: [],
        confidence: 0,
      },
      steps: 0,
      toolCalls: 0,
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      models: [],
      escalationLevel: 0,
      pendingApprovals: [],
      memoryIds,
    };
    let invalid = 0;
    let final: AgentResult | null = null;
    const deadline = Date.now() + agent.timeoutSeconds * 1000;

    try {
      while (!final && out.steps < agent.maxSteps) {
        if (Date.now() > deadline)
          throw new ModelError("timeout", `Agent run exceeded ${agent.timeoutSeconds}s`);
        if (out.costUsd >= agent.maxCostUsd) {
          final = {
            outcome: "blocked",
            summary: `Agent cost limit of $${agent.maxCostUsd} reached`,
            findings: [],
            plan: [],
            artefacts: [],
            blockers: ["agent cost limit"],
            confidence: 0,
          };
          break;
        }
        out.steps++;
        const res = await this.intelligence.generate(
          {
            requestId: newId(),
            tenantId: envelope.tenantId,
            projectId: envelope.projectId,
            workflowId: envelope.workflowId,
            taskId: envelope.taskId,
            agentId: agent.id,
            agentVersion: agent.version,
            promptVersion: `${agent.slug}@${agent.version}`,
            purpose: input.purpose ?? purposeFor(agent.role),
            workloadClass: agent.modelPolicy.workloadClass,
            preferredProvider: agent.modelPolicy.preferredProvider,
            systemInstructions,
            stableContext,
            messages,
            tools,
            maxOutputTokens: agent.maxOutputTokens,
            cachePolicy: agent.cachePolicy,
            dataClassification: toolContext.project.dataClassification,
            // Reuse only within the same task attempt and agent version: an activity retry replays
            // identical steps from cache instead of paying for them twice.
            contextFingerprint: `${envelope.taskId}:${agent.slug}@${agent.version}:a${attempt}:${envelope.repositoryRef?.commitSha ?? "-"}`,
            escalationLevel: out.escalationLevel,
            metadata: { role: agent.role, agentSlug: agent.slug },
          },
          { signal: input.signal },
        );
        out.costUsd += res.costUsd ?? 0;
        out.inputTokens += res.usage.inputTokens;
        out.outputTokens += res.usage.outputTokens;
        if (!out.models.includes(`${res.provider}/${res.model}`))
          out.models.push(`${res.provider}/${res.model}`);

        if (res.toolCalls.length === 0) {
          messages.push({ role: "assistant", content: res.text || "(no output)" });
          invalid++;
          if (res.stopReason === "refusal") {
            final = {
              outcome: "failed",
              summary: "The model declined this task",
              findings: [],
              plan: [],
              artefacts: [],
              blockers: ["model refusal"],
              confidence: 0,
            };
            break;
          }
          messages.push({
            role: "user",
            content: `Continue the task with tools, and finish by calling ${SUBMIT_TOOL}.`,
          });
          this.maybeEscalate(agent, out, invalid);
          continue;
        }
        messages.push({ role: "assistant", content: res.text, toolCalls: res.toolCalls });
        for (const call of res.toolCalls) {
          if (final) {
            messages.push({
              role: "tool",
              toolCallId: call.id,
              toolName: call.name,
              content: "Skipped: result already submitted",
              isError: true,
            });
            continue;
          }
          if (call.name === SUBMIT_TOOL) {
            const v = validateResult(agent, call.arguments);
            if (v.ok) {
              final = v.value;
              await withTenant(this.db, { tenantId: envelope.tenantId }, (tx) =>
                recordEvent(tx, envelope.tenantId, {
                  eventType: "agent.output.validated",
                  actor,
                  ...scope,
                  data: { runId, outcome: v.value.outcome },
                }),
              );
              messages.push({
                role: "tool",
                toolCallId: call.id,
                toolName: call.name,
                content: "Result accepted",
                isError: false,
              });
            } else {
              invalid++;
              await withTenant(this.db, { tenantId: envelope.tenantId }, (tx) =>
                recordEvent(tx, envelope.tenantId, {
                  eventType: "agent.output.rejected",
                  actor,
                  ...scope,
                  data: { runId, problem: v.problem },
                }),
              );
              messages.push({
                role: "tool",
                toolCallId: call.id,
                toolName: call.name,
                content: `Result rejected, fix and resubmit: ${v.problem}`,
                isError: true,
              });
              this.maybeEscalate(agent, out, invalid);
            }
            continue;
          }
          out.toolCalls++;
          const r = await this.tools.call(toolContext, {
            toolCallId: `${agent.slug}:a${attempt}:${call.id}`,
            name: call.name,
            args: call.arguments,
          });
          if (r.approvalRequestId && !out.pendingApprovals.includes(r.approvalRequestId))
            out.pendingApprovals.push(r.approvalRequestId);
          messages.push({
            role: "tool",
            toolCallId: call.id,
            toolName: call.name,
            content: r.content,
            isError: r.isError,
          });
        }
      }
      if (!final) {
        final = {
          outcome: "blocked",
          summary: `Stopped after ${out.steps} steps without a valid result`,
          findings: [],
          plan: [],
          artefacts: [],
          blockers: ["step limit reached"],
          confidence: 0,
        };
      }
    } catch (err) {
      if (err instanceof BudgetExceededError) {
        final = {
          outcome: "blocked",
          summary: `Budget exhausted at ${err.scope} scope`,
          findings: [],
          plan: [],
          artefacts: [],
          blockers: [`${err.scope} budget of $${err.limitUsd} reached`],
          confidence: 0,
        };
      } else {
        await this.finish(
          envelope,
          actor,
          scope,
          runId,
          out,
          null,
          err instanceof Error ? err.message : String(err),
        );
        throw err;
      }
    }
    if (out.pendingApprovals.length && final.outcome === "completed") {
      final = {
        ...final,
        outcome: "blocked",
        blockers: [...final.blockers, `awaiting approval: ${out.pendingApprovals.join(", ")}`],
      };
    }
    out.result = final;
    await this.finish(envelope, actor, scope, runId, out, final, null);
    return out;
  }

  private maybeEscalate(agent: AgentDefinition, out: RunAgentOutput, invalid: number): void {
    if (agent.modelPolicy.allowEscalation && invalid >= 2 && out.escalationLevel < 2) {
      out.escalationLevel++;
    }
  }

  private async finish(
    envelope: TaskEnvelope,
    actor: Actor,
    scope: { projectId: string; workflowId: string; taskId: string; correlationId?: string },
    runId: string,
    out: RunAgentOutput,
    result: AgentResult | null,
    error: string | null,
  ): Promise<void> {
    await withTenant(this.db, { tenantId: envelope.tenantId }, async (tx) => {
      await tx
        .update(agentRuns)
        .set({
          status: error ? "failed" : "completed",
          steps: out.steps,
          toolCalls: out.toolCalls,
          inputTokens: out.inputTokens,
          outputTokens: out.outputTokens,
          costUsd: out.costUsd,
          outcome: result?.outcome ?? null,
          confidence: result?.confidence ?? null,
          result: result as unknown as Record<string, unknown> | null,
          error,
          finishedAt: new Date(),
        })
        .where(eq(agentRuns.id, runId));
      await recordEvent(tx, envelope.tenantId, {
        eventType: "agent.stopped",
        actor,
        ...scope,
        data: {
          runId,
          outcome: result?.outcome ?? "error",
          steps: out.steps,
          toolCalls: out.toolCalls,
          costUsd: out.costUsd,
          models: out.models,
          escalationLevel: out.escalationLevel,
          error,
        },
      });
    });
  }
}

export function purposeFor(role: string): string {
  if (role === "project-director" || role === "software-architect") return "plan_task";
  if (role === "code-reviewer" || role === "qa-engineer") return "review_change";
  if (role === "security-reviewer") return "security_review";
  if (role === "research-analyst") return "research_question";
  if (role === "cost-analyst") return "analysis_cost";
  if (role === "documentation-writer") return "docs_update";
  return "implement_task";
}
