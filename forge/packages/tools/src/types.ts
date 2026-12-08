import type { z } from "zod";
import type { DataClassification } from "@forge/contracts";
import type { AgentGrant, ToolPolicyInfo } from "@forge/policy";
import type { SandboxApi } from "@forge/sandbox";
import type { MemoryService } from "@forge/memory";

export interface ToolProjectContext {
  id: string;
  dataClassification: DataClassification;
  sensitivePaths: string[];
  isControlPlane: boolean;
  testCommand: string | null;
  lintCommand: string | null;
  buildCommand: string | null;
}

export interface ToolContext {
  tenantId: string;
  project: ToolProjectContext;
  workflowId?: string;
  taskId: string;
  taskRisk: "low" | "moderate" | "high" | "critical";
  agent: AgentGrant & { name: string };
  sandboxId?: string;
  sandbox: SandboxApi;
  memory?: MemoryService;
  correlationId?: string;
}

export interface ToolOutput {
  /** What the agent sees. Untrusted content is fenced by the gateway before it is returned. */
  content: string;
  /** Structured data kept for the audit record and downstream steps. */
  data?: Record<string, unknown>;
  /** Untrusted output (file contents, command output, web pages) is fenced as data. */
  untrustedSource?: string;
  isError?: boolean;
}

export interface ToolDefinition<A extends z.ZodTypeAny = z.ZodTypeAny> {
  policy: ToolPolicyInfo;
  description: string;
  args: A;
  /** Paths the call will touch, for path-based risk classification. */
  touchedPaths?(args: z.infer<A>): string[];
  /** Read-only tools may be cached per workspace version. */
  cacheable?: boolean;
  /** Write tools bump the workspace version so cached reads are not reused after a change. */
  mutatesWorkspace?: boolean;
  needsSandbox?: boolean;
  execute(ctx: ToolContext, args: z.infer<A>): Promise<ToolOutput>;
}

export function defineTool<A extends z.ZodTypeAny>(def: ToolDefinition<A>): ToolDefinition<A> {
  return def;
}
