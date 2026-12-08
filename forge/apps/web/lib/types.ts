/** Shapes the console reads from the API. Kept loose where the console only displays a field. */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface Project {
  id: string;
  slug: string;
  name: string;
  description: string;
  repositoryFullName: string | null;
  repositoryUrl: string | null;
  defaultBranch: string;
  runtimeStack: string[];
  riskTier: string;
  monthlyBudgetUsd: number;
  dataClassification: string;
  testCommand: string | null;
  lintCommand: string | null;
  buildCommand: string | null;
  sensitivePaths: string[];
  profile: {
    languages?: Record<string, number>;
    frameworks?: string[];
    packageManagers?: string[];
    commands?: Record<string, string>;
    testFiles?: string[];
    modules?: string[];
    fileCount?: number;
    dependencies?: { name: string; version: string; dev?: boolean }[];
    readmeExcerpt?: string;
    ciFiles?: string[];
    migrationDirs?: string[];
  };
  version: number;
  createdAt: string;
  monthSpendUsd: number;
  openTasks?: number;
  members?: { userId: string; name: string; email: string; role: string }[];
  recentWorkflows?: Workflow[];
}

export interface Workflow {
  id: string;
  projectId: string;
  kind: string;
  status: string;
  rootTaskId: string;
  temporalWorkflowId: string;
  budgetUsd: number;
  spentUsd: number;
  createdAt: string;
  closedAt: string | null;
}

export interface Task {
  id: string;
  projectId: string;
  parentTaskId: string | null;
  workflowId: string | null;
  title: string;
  objective: string;
  kind: string;
  role: string | null;
  acceptanceCriteria: string[];
  riskLevel: string;
  priority: number;
  status: string;
  statusReason: string | null;
  assignedAgentId: string | null;
  attempt: number;
  budget: { maxUsd: number; maxInputTokens: number; maxOutputTokens: number };
  spentUsd: number;
  result: AgentResult | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface AgentResult {
  outcome: string;
  summary: string;
  findings?: {
    summary: string;
    confidence: number;
    evidence: { kind: string; ref: string; detail?: string }[];
  }[];
  blockers?: string[];
  plan?: { title: string; role: string; objective?: string; dependsOn?: string[] }[];
  verdict?: string;
  artefacts?: { kind: string; name: string; content?: string }[];
  confidence?: number;
  [k: string]: unknown;
}

export interface Approval {
  id: string;
  projectId: string;
  workflowId: string | null;
  taskId: string | null;
  action: string;
  risk: string;
  targetEnvironment: string;
  summary: string;
  detail: {
    diff?: string;
    plan?: string;
    evidence?: { kind: string; ref: string; detail?: string }[];
    rollback?: string;
    [k: string]: unknown;
  };
  status: string;
  requestedBy: { id: string; name?: string; type: string };
  decidedBy: string | null;
  decidedAt: string | null;
  reason: string | null;
  expiresAt: string | null;
  createdAt: string;
  canDecide: boolean;
}

export interface EventRow {
  id: string;
  projectId: string | null;
  workflowId: string | null;
  taskId: string | null;
  eventType: string;
  actor: { type: string; id: string; name?: string };
  data: Record<string, unknown>;
  occurredAt: string;
}

export interface AgentRun {
  id: string;
  taskId: string;
  agentId: string;
  agentName?: string;
  agentSlug?: string;
  agentVersion: number;
  status: string;
  steps: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  outcome: string | null;
  confidence: number | null;
  result: AgentResult | null;
  error: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface ToolInvocation {
  id: string;
  taskId: string;
  agentId: string | null;
  tool: string;
  args: Record<string, unknown>;
  decision: string;
  rule: string;
  risk: string;
  status: string;
  resultSummary: string;
  cached: boolean;
  durationMs: number | null;
  createdAt: string;
}

export interface TestRun {
  id: string;
  projectId: string;
  taskId: string | null;
  commitSha: string;
  command: string;
  status: string;
  exitCode: number | null;
  passed: number;
  failed: number;
  skipped: number;
  durationMs: number;
  failures: { name: string; message?: string }[];
  createdAt: string;
}

export interface PullRequest {
  id: string;
  repository: string;
  number: number | null;
  url: string | null;
  branch: string;
  headSha: string;
  status: string;
  createdAt: string;
}

export interface Artefact {
  id: string;
  taskId: string;
  kind: string;
  name: string;
  bytes: number;
  createdAt: string;
  content?: string;
}

export interface ReviewFinding {
  id: string;
  taskId: string;
  severity: string;
  file: string | null;
  line: number | null;
  message: string;
  status?: string;
  createdAt: string;
}

export interface WorkflowStatus {
  phase: string;
  paused: boolean;
  cancelled: boolean;
  pendingApprovals: string[];
  tasks: { id: string; title: string; role: string; status: string }[];
  costUsd: number;
  verification?: { status: string; passed: number; failed: number };
  pullRequest?: { status: string; branch: string; headSha: string };
  error?: string;
}

export interface TaskDetail {
  task: Task;
  subtasks: Task[];
  dependencies: { taskId: string; dependsOnTaskId: string }[];
  workflow: Workflow | null;
  agentRuns: AgentRun[];
  timeline: EventRow[];
  toolInvocations: ToolInvocation[];
  testRuns: TestRun[];
  approvals: Approval[];
  reviewFindings: ReviewFinding[];
  artefacts: Artefact[];
  pullRequests: PullRequest[];
  live: WorkflowStatus | null;
}

export interface Agent {
  id: string;
  slug: string;
  name: string;
  role: string;
  department: string;
  description: string;
  systemInstructions: string;
  capabilities: string[];
  allowedTools: string[];
  deniedTools: string[];
  permissionLevel: string;
  modelPolicy: { workloadClass: string; allowEscalation: boolean; pinnedModel?: string };
  cachePolicy: { exact: boolean; semantic: boolean; ttlSeconds: number; semanticThreshold: number };
  memoryPolicy: { classes: string[]; maxRecords: number; includeHypotheses: boolean };
  maxSteps: number;
  maxOutputTokens: number;
  maxCostUsd: number;
  timeoutSeconds: number;
  concurrencyLimit: number;
  maxDataClassification: string;
  version: number;
  status: string;
  createdAt: string;
  stats?: {
    runs: number;
    successRate: number;
    running: number;
    costUsd: number;
    avgSteps: number;
    avgConfidence: number;
  };
  state?: string;
}

export interface Metrics {
  requests: number;
  costUsd: number;
  savedUsd: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheHits: number;
  exactHits: number;
  semanticHits: number;
  failures: number;
  escalations: number;
  unpriced: number;
  avgLatencyMs: number;
}

export interface IntelligenceSummary {
  windowDays: number;
  providerMode: string;
  totals: Metrics & { cacheHitRate: number; escalationRate: number };
  outcomes: {
    workflowsDelivered: number;
    workflowsNotDelivered: number;
    deliveredSpendUsd: number;
    wastedSpendUsd: number;
    costPerSuccessfulWorkflowUsd: number | null;
    tasksCompleted: number;
    costPerCompletedTaskUsd: number | null;
  };
  byModel: (Metrics & { provider: string; model: string })[];
  byWorkload: (Metrics & { workloadClass: string })[];
  byAgent: (Metrics & { agentId: string | null; agentName: string | null })[];
  byProject: (Metrics & { projectId: string | null; projectName: string | null; budget: number | null })[];
  byDay: { day: string; costUsd: number | string | null; requests: number; cacheHits: number }[];
}

export interface MemoryRecord {
  id: string;
  projectId: string | null;
  scope: string;
  memoryClass: string;
  title: string;
  content: string;
  status: string;
  confidence: number;
  dataClassification: string;
  sources: { kind: string; ref: string; retrievedAt?: string }[];
  tags: string[];
  createdAt: string;
  updatedAt: string;
  ageDays?: number;
  stale?: boolean;
}
