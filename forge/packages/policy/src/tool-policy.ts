import {
  CLASSIFICATION_RANK,
  type DataClassification,
  PERMISSION_RANK,
  type PermissionLevel,
  RISK_RANK,
  type RiskTier,
} from "@forge/contracts";

export type ToolFamily =
  "repository" | "development" | "browser" | "research" | "infrastructure" | "data" | "memory";

/** What a tool does to the world, which decides the permission level it needs. */
export type SideEffect = "none" | "workspace" | "external_write" | "protected";

export interface ToolPolicyInfo {
  name: string;
  family: ToolFamily;
  sideEffect: SideEffect;
  /** Baseline risk of calling the tool at all; arguments can raise it. */
  baseRisk: RiskTier;
}

export interface AgentGrant {
  agentId: string;
  permissionLevel: PermissionLevel;
  allowedTools: string[];
  deniedTools: string[];
  maxDataClassification: DataClassification;
}

export interface ToolCallContext {
  tenantId: string;
  projectId: string;
  taskId: string;
  taskRisk: RiskTier;
  projectClassification: DataClassification;
  sensitivePaths: string[];
  /** Paths the call touches, extracted from its arguments by the tool. */
  touchedPaths: string[];
  /** Approvals already recorded for this task, by action key. */
  grantedApprovals: string[];
}

export interface PolicyDecision {
  allowed: boolean;
  /** Allowed only after a human approval with this key is recorded. */
  requiresApproval: boolean;
  approvalKey?: string;
  risk: RiskTier;
  reason: string;
  rule: string;
}

export const REQUIRED_LEVEL: Record<SideEffect, PermissionLevel> = {
  none: "observe",
  workspace: "experiment",
  external_write: "propose",
  protected: "execute",
};

/** Paths whose changes are high risk in any project, whatever the project declares. */
export const DEFAULT_HIGH_RISK_PATTERNS: RegExp[] = [
  /(^|\/)(auth|authn|authz|authentication|authorization|permissions?|rbac|acl)(\/|\.|_|-|$)/i,
  /(^|\/)(billing|payments?|invoic\w*)(\/|\.|_|-|$)/i,
  /(^|\/)migrations?\//i,
  /(^|\/)(deploy|deployment|infra|terraform|k8s|helm)(\/|$)/i,
  /(^|\/)\.github\/workflows\//i,
  /(^|\/)(Dockerfile|compose\.ya?ml|docker-compose\.ya?ml)$/i,
  /(^|\/)\.env(\.|$)/i,
  /(^|\/)(secrets?|credentials?)(\/|\.|$)/i,
];

/** Paths inside FORGE itself that agents may never change through tools: policy, audit and permissions. */
export const CONTROL_PLANE_PROTECTED: RegExp[] = [
  /(^|\/)packages\/policy\//,
  /(^|\/)packages\/database\/migrations\//,
  /(^|\/)apps\/api\/src\/(auth|audit|approvals)\//,
];

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\u0000")
    .replace(/\*/g, "[^/]*")
    .replace(/\u0000/g, ".*");
  return new RegExp(`^${escaped}`);
}

export function maxRisk(...tiers: RiskTier[]): RiskTier {
  return tiers.reduce((a, b) => (RISK_RANK[b] > RISK_RANK[a] ? b : a), "low");
}

/** Risk of changing a set of files, from the default patterns and the project's own sensitive paths. */
export function classifyPathRisk(
  paths: string[],
  sensitivePaths: string[],
  isControlPlane = false,
): RiskTier {
  let risk: RiskTier = "low";
  const projectPatterns = sensitivePaths.map(globToRegExp);
  for (const raw of paths) {
    const p = raw.replace(/^\.?\/+/, "");
    if (isControlPlane && CONTROL_PLANE_PROTECTED.some((r) => r.test(p))) return "critical";
    if (DEFAULT_HIGH_RISK_PATTERNS.some((r) => r.test(p)) || projectPatterns.some((r) => r.test(p))) {
      risk = maxRisk(risk, "high");
    } else {
      risk = maxRisk(risk, "moderate");
    }
  }
  return risk;
}

function deny(rule: string, reason: string, risk: RiskTier): PolicyDecision {
  return { allowed: false, requiresApproval: false, risk, reason, rule };
}

/**
 * Decide whether an agent may make a tool call. This runs in the Tool Gateway, outside the model:
 * nothing in a model response can change the inputs it reads.
 */
export function authorizeToolCall(
  agent: AgentGrant,
  tool: ToolPolicyInfo,
  ctx: ToolCallContext,
  opts: { isControlPlaneProject?: boolean } = {},
): PolicyDecision {
  const pathRisk =
    tool.sideEffect === "none" || ctx.touchedPaths.length === 0
      ? "low"
      : classifyPathRisk(ctx.touchedPaths, ctx.sensitivePaths, opts.isControlPlaneProject ?? false);
  const risk = maxRisk(tool.baseRisk, pathRisk);

  if (agent.deniedTools.includes(tool.name)) {
    return deny("tool.denied", `Tool ${tool.name} is explicitly denied for this agent`, risk);
  }
  const granted = agent.allowedTools.some(
    (t) => t === tool.name || (t.endsWith(".*") && tool.name.startsWith(t.slice(0, -1))),
  );
  if (!granted) {
    return deny("tool.not_granted", `Tool ${tool.name} is not in this agent's grants`, risk);
  }
  const needed = REQUIRED_LEVEL[tool.sideEffect];
  if (PERMISSION_RANK[agent.permissionLevel] < PERMISSION_RANK[needed]) {
    return deny(
      "permission.level",
      `Tool ${tool.name} needs permission level ${needed}; the agent has ${agent.permissionLevel}`,
      risk,
    );
  }
  if (CLASSIFICATION_RANK[ctx.projectClassification] > CLASSIFICATION_RANK[agent.maxDataClassification]) {
    return deny(
      "data.classification",
      `Project data is ${ctx.projectClassification}; the agent is cleared for ${agent.maxDataClassification}`,
      risk,
    );
  }
  if (risk === "critical" && opts.isControlPlaneProject && pathRisk === "critical") {
    return deny(
      "control_plane.protected",
      "Agents may not change FORGE policy, audit or permission code",
      risk,
    );
  }
  if (RISK_RANK[risk] >= RISK_RANK.high && tool.sideEffect !== "none") {
    const approvalKey = `${tool.name}:${ctx.taskId}`;
    if (!ctx.grantedApprovals.includes(approvalKey)) {
      return {
        allowed: false,
        requiresApproval: true,
        approvalKey,
        risk,
        reason: `A ${risk}-risk ${tool.name} call needs a recorded human approval`,
        rule: "approval.required",
      };
    }
  }
  if (tool.sideEffect === "protected") {
    const approvalKey = `${tool.name}:${ctx.taskId}`;
    if (!ctx.grantedApprovals.includes(approvalKey)) {
      return {
        allowed: false,
        requiresApproval: true,
        approvalKey,
        risk: maxRisk(risk, "critical"),
        reason: `${tool.name} is a protected action and needs a recorded human approval`,
        rule: "approval.protected_action",
      };
    }
  }
  return { allowed: true, requiresApproval: false, risk, reason: "Granted", rule: "allow" };
}
