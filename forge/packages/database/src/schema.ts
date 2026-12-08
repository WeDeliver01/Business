import { sql } from "drizzle-orm";
import {
  boolean,
  customType,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from "drizzle-orm/pg-core";

/** Embedding width used by FORGE. The hashing embedder and the OpenAI adapter both produce this size. */
export const EMBEDDING_DIMENSIONS = 256;

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

const ts = (name?: string) =>
  name
    ? timestamp(name, { withTimezone: true, mode: "date" })
    : timestamp({ withTimezone: true, mode: "date" });
const createdAt = () => ts().notNull().defaultNow();
const money = () => numeric({ precision: 16, scale: 6, mode: "number" });
const id = () => text().primaryKey();
const tenantId = () =>
  text()
    .notNull()
    .references(() => tenants.id);

// ---------------------------------------------------------------- identity

export const tenants = pgTable("tenants", {
  id: id(),
  slug: text().notNull().unique(),
  name: text().notNull(),
  monthlyBudgetUsd: money().notNull().default(500),
  softThresholdPct: integer().notNull().default(80),
  createdAt: createdAt(),
});

export const users = pgTable(
  "users",
  {
    id: id(),
    tenantId: tenantId(),
    email: text().notNull(),
    name: text().notNull(),
    role: text().notNull(),
    passwordHash: text().notNull(),
    mfaSecret: text(),
    createdAt: createdAt(),
    disabledAt: ts(),
  },
  (t) => [uniqueIndex("users_email_key").on(sql`lower(${t.email})`)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    tenantId: tenantId(),
    userId: text()
      .notNull()
      .references(() => users.id),
    tokenHash: text().notNull().unique(),
    userAgent: text().notNull().default(""),
    ip: text().notNull().default(""),
    createdAt: createdAt(),
    expiresAt: ts().notNull(),
    revokedAt: ts(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

// ---------------------------------------------------------------- projects

export const projects = pgTable(
  "projects",
  {
    id: id(),
    tenantId: tenantId(),
    slug: text().notNull(),
    name: text().notNull(),
    description: text().notNull().default(""),
    repositoryFullName: text(),
    repositoryUrl: text(),
    defaultBranch: text().notNull().default("main"),
    runtimeStack: jsonb().$type<string[]>().notNull().default([]),
    riskTier: text().notNull().default("moderate"),
    monthlyBudgetUsd: money().notNull().default(100),
    dataClassification: text().notNull().default("confidential"),
    testCommand: text(),
    lintCommand: text(),
    buildCommand: text(),
    sensitivePaths: jsonb().$type<string[]>().notNull().default([]),
    isControlPlane: boolean().notNull().default(false),
    profile: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    version: integer().notNull().default(1),
    createdAt: createdAt(),
    updatedAt: createdAt(),
    archivedAt: ts(),
  },
  (t) => [uniqueIndex("projects_tenant_slug_key").on(t.tenantId, t.slug)],
);

export const projectMembers = pgTable(
  "project_members",
  {
    tenantId: tenantId(),
    projectId: text()
      .notNull()
      .references(() => projects.id),
    userId: text()
      .notNull()
      .references(() => users.id),
    role: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

// ---------------------------------------------------------------- workforce

export const agents = pgTable(
  "agents",
  {
    id: id(),
    tenantId: tenantId(),
    slug: text().notNull(),
    name: text().notNull(),
    role: text().notNull(),
    department: text().notNull(),
    status: text().notNull().default("active"),
    currentVersion: integer().notNull(),
    permissionLevel: text().notNull(),
    rowVersion: integer().notNull().default(1),
    createdAt: createdAt(),
    updatedAt: createdAt(),
  },
  (t) => [uniqueIndex("agents_tenant_slug_key").on(t.tenantId, t.slug)],
);

/** Immutable: a change to an agent creates a new version row. */
export const agentVersions = pgTable(
  "agent_versions",
  {
    id: id(),
    tenantId: tenantId(),
    agentId: text()
      .notNull()
      .references(() => agents.id),
    version: integer().notNull(),
    definition: jsonb().$type<Record<string, unknown>>().notNull(),
    promptHash: text().notNull(),
    createdBy: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("agent_versions_agent_version_key").on(t.agentId, t.version)],
);

export const projectAgents = pgTable(
  "project_agents",
  {
    tenantId: tenantId(),
    projectId: text()
      .notNull()
      .references(() => projects.id),
    agentId: text()
      .notNull()
      .references(() => agents.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.agentId] })],
);

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text()
      .notNull()
      .references(() => projects.id),
    workflowId: text(),
    taskId: text().notNull(),
    agentId: text()
      .notNull()
      .references(() => agents.id),
    agentVersion: integer().notNull(),
    status: text().notNull(),
    steps: integer().notNull().default(0),
    toolCalls: integer().notNull().default(0),
    inputTokens: integer().notNull().default(0),
    outputTokens: integer().notNull().default(0),
    costUsd: money().notNull().default(0),
    outcome: text(),
    confidence: doublePrecision(),
    result: jsonb().$type<Record<string, unknown>>(),
    error: text(),
    startedAt: createdAt(),
    finishedAt: ts(),
  },
  (t) => [
    index("agent_runs_agent_idx").on(t.agentId, t.startedAt),
    index("agent_runs_task_idx").on(t.taskId),
  ],
);

// ---------------------------------------------------------------- work

export const workflows = pgTable(
  "workflows",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text()
      .notNull()
      .references(() => projects.id),
    kind: text().notNull(),
    status: text().notNull(),
    rootTaskId: text(),
    temporalWorkflowId: text().notNull().unique(),
    temporalRunId: text(),
    budgetUsd: money().notNull(),
    spentUsd: money().notNull().default(0),
    createdBy: text().notNull(),
    createdAt: createdAt(),
    updatedAt: createdAt(),
    closedAt: ts(),
  },
  (t) => [index("workflows_project_idx").on(t.projectId, t.createdAt)],
);

export const tasks = pgTable(
  "tasks",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text()
      .notNull()
      .references(() => projects.id),
    parentTaskId: text(),
    workflowId: text(),
    title: text().notNull(),
    objective: text().notNull(),
    kind: text().notNull(),
    role: text(),
    acceptanceCriteria: jsonb().$type<string[]>().notNull(),
    riskLevel: text().notNull(),
    priority: integer().notNull().default(3),
    status: text().notNull(),
    assignedAgentId: text(),
    attempt: integer().notNull().default(0),
    budget: jsonb().$type<{ maxUsd: number; maxInputTokens: number; maxOutputTokens: number }>().notNull(),
    spentUsd: money().notNull().default(0),
    dueAt: ts(),
    contextRefs: jsonb().$type<string[]>().notNull().default([]),
    result: jsonb().$type<Record<string, unknown>>(),
    statusReason: text(),
    createdBy: text().notNull(),
    rowVersion: integer().notNull().default(1),
    createdAt: createdAt(),
    updatedAt: createdAt(),
  },
  (t) => [
    index("tasks_project_status_idx").on(t.projectId, t.status),
    index("tasks_workflow_idx").on(t.workflowId),
    index("tasks_parent_idx").on(t.parentTaskId),
  ],
);

export const taskDependencies = pgTable(
  "task_dependencies",
  {
    tenantId: tenantId(),
    taskId: text()
      .notNull()
      .references(() => tasks.id),
    dependsOnTaskId: text()
      .notNull()
      .references(() => tasks.id),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.dependsOnTaskId] })],
);

export const approvalRequests = pgTable(
  "approval_requests",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text()
      .notNull()
      .references(() => projects.id),
    workflowId: text(),
    taskId: text(),
    actionKey: text().notNull(),
    action: text().notNull(),
    risk: text().notNull(),
    targetEnvironment: text().notNull().default("workspace"),
    summary: text().notNull(),
    detail: jsonb()
      .$type<{ diff?: string; plan?: string; evidence?: unknown[]; risks?: string[]; rollback?: string }>()
      .notNull()
      .default({}),
    status: text().notNull().default("pending"),
    requestedBy: jsonb().$type<{ type: string; id: string; name?: string }>().notNull(),
    decidedBy: text(),
    decidedAt: ts(),
    reason: text(),
    expiresAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [
    index("approvals_status_idx").on(t.tenantId, t.status),
    uniqueIndex("approvals_pending_action_key")
      .on(t.actionKey)
      .where(sql`status = 'pending'`),
  ],
);

export const toolInvocations = pgTable(
  "tool_invocations",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text().notNull(),
    taskId: text(),
    agentId: text(),
    tool: text().notNull(),
    args: jsonb().$type<Record<string, unknown>>().notNull(),
    decision: text().notNull(),
    rule: text().notNull(),
    risk: text().notNull(),
    status: text().notNull(),
    resultSummary: text(),
    cached: boolean().notNull().default(false),
    durationMs: integer(),
    idempotencyKey: text().unique(),
    createdAt: createdAt(),
  },
  (t) => [
    index("tool_invocations_task_idx").on(t.taskId),
    index("tool_invocations_decision_idx").on(t.tenantId, t.decision, t.createdAt),
  ],
);

export const artefacts = pgTable(
  "artefacts",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text()
      .notNull()
      .references(() => projects.id),
    taskId: text(),
    kind: text().notNull(),
    name: text().notNull(),
    content: text(),
    objectKey: text(),
    sha256: text().notNull(),
    bytes: integer().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("artefacts_task_idx").on(t.taskId)],
);

export const pullRequests = pgTable("pull_requests", {
  id: id(),
  tenantId: tenantId(),
  projectId: text()
    .notNull()
    .references(() => projects.id),
  taskId: text(),
  workflowId: text(),
  repository: text().notNull(),
  number: integer(),
  url: text(),
  branch: text().notNull(),
  headSha: text(),
  status: text().notNull(),
  idempotencyKey: text().notNull().unique(),
  createdAt: createdAt(),
});

export const sandboxes = pgTable("sandboxes", {
  id: id(),
  tenantId: tenantId(),
  projectId: text().notNull(),
  taskId: text(),
  driver: text().notNull(),
  image: text().notNull(),
  status: text().notNull(),
  commitSha: text(),
  branch: text(),
  limits: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  createdAt: createdAt(),
  destroyedAt: ts(),
});

// ---------------------------------------------------------------- intelligence

export const modelCatalog = pgTable(
  "model_catalog",
  {
    id: id(),
    provider: text().notNull(),
    model: text().notNull(),
    displayName: text().notNull(),
    contextWindow: integer().notNull(),
    maxOutputTokens: integer().notNull(),
    toolUse: boolean().notNull(),
    structuredOutput: boolean().notNull(),
    promptCaching: boolean().notNull(),
    streaming: boolean().notNull(),
    status: text().notNull().default("approved"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("model_catalog_key").on(t.provider, t.model)],
);

export const pricingVersions = pgTable("pricing_versions", {
  id: id(),
  version: text().notNull().unique(),
  effectiveFrom: ts().notNull(),
  source: text().notNull(),
  createdAt: createdAt(),
});

export const modelPrices = pgTable(
  "model_prices",
  {
    pricingVersionId: text()
      .notNull()
      .references(() => pricingVersions.id),
    provider: text().notNull(),
    model: text().notNull(),
    inputPerMtok: money().notNull(),
    outputPerMtok: money().notNull(),
    cacheWritePerMtok: money().notNull(),
    cacheReadPerMtok: money().notNull(),
  },
  (t) => [primaryKey({ columns: [t.pricingVersionId, t.provider, t.model] })],
);

export const routingPolicies = pgTable(
  "routing_policies",
  {
    id: id(),
    tenantId: tenantId(),
    name: text().notNull(),
    workloadClass: text().notNull(),
    tiers: jsonb().$type<Array<{ provider: string; model: string; maxCostPerCallUsd?: number }>>().notNull(),
    fallbacks: jsonb().$type<Array<{ provider: string; model: string }>>().notNull().default([]),
    effectiveFrom: ts().notNull().defaultNow(),
    effectiveTo: ts(),
    evaluationScore: doublePrecision(),
    createdBy: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("routing_policies_class_idx").on(t.tenantId, t.workloadClass, t.effectiveFrom)],
);

/** Immutable observation of every model call, cached or not. */
export const modelRequests = pgTable(
  "model_requests",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text().notNull(),
    workflowId: text(),
    taskId: text(),
    agentId: text(),
    agentVersion: integer(),
    promptVersion: text(),
    purpose: text().notNull(),
    workloadClass: text().notNull(),
    provider: text().notNull(),
    model: text().notNull(),
    routeId: text().notNull(),
    escalationLevel: integer().notNull().default(0),
    status: text().notNull(),
    errorCode: text(),
    cacheHit: boolean().notNull().default(false),
    cacheType: text(),
    similarity: doublePrecision(),
    inputTokens: integer().notNull().default(0),
    outputTokens: integer().notNull().default(0),
    cacheReadTokens: integer().notNull().default(0),
    cacheWriteTokens: integer().notNull().default(0),
    costUsd: money(),
    estimatedCostUsd: money(),
    savedUsd: money().notNull().default(0),
    pricingVersion: text(),
    latencyMs: integer().notNull().default(0),
    attempts: integer().notNull().default(1),
    createdAt: createdAt(),
  },
  (t) => [
    index("model_requests_project_idx").on(t.tenantId, t.projectId, t.createdAt),
    index("model_requests_task_idx").on(t.taskId),
  ],
);

/** Immutable money movements. Corrections are new rows of kind 'adjustment'. */
export const costLedger = pgTable(
  "cost_ledger",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text().notNull(),
    workflowId: text(),
    taskId: text(),
    agentId: text(),
    modelRequestId: text(),
    kind: text().notNull(),
    amountUsd: money().notNull(),
    note: text(),
    createdAt: createdAt(),
  },
  (t) => [
    index("cost_ledger_project_idx").on(t.tenantId, t.projectId, t.createdAt),
    index("cost_ledger_task_idx").on(t.taskId),
  ],
);

export const budgetReservations = pgTable(
  "budget_reservations",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text().notNull(),
    workflowId: text(),
    taskId: text(),
    requestId: text().notNull().unique(),
    amountUsd: money().notNull(),
    status: text().notNull().default("held"),
    createdAt: createdAt(),
    settledAt: ts(),
  },
  (t) => [
    index("budget_reservations_held_idx")
      .on(t.tenantId, t.projectId)
      .where(sql`status = 'held'`),
  ],
);

export const semanticCacheEntries = pgTable(
  "semantic_cache_entries",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text().notNull(),
    scopeKey: text().notNull(),
    purpose: text().notNull(),
    queryText: text().notNull(),
    embedding: vector({ dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    response: jsonb().$type<Record<string, unknown>>().notNull(),
    sourceRequestId: text().notNull(),
    validated: boolean().notNull().default(false),
    hits: integer().notNull().default(0),
    createdAt: createdAt(),
    expiresAt: ts().notNull(),
    invalidatedAt: ts(),
    invalidationReason: text(),
  },
  (t) => [index("semantic_cache_scope_idx").on(t.tenantId, t.projectId, t.scopeKey)],
);

export const cacheInvalidations = pgTable("cache_invalidations", {
  id: id(),
  tenantId: tenantId(),
  projectId: text(),
  scope: text().notNull(),
  reason: text().notNull(),
  keysRemoved: integer().notNull().default(0),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------- memory

export const memoryRecords = pgTable(
  "memory_records",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text(),
    memoryClass: text().notNull(),
    title: text().notNull(),
    content: text().notNull(),
    status: text().notNull(),
    confidence: doublePrecision().notNull(),
    dataClassification: text().notNull(),
    sources: jsonb()
      .$type<Array<{ kind: string; ref: string; retrievedAt?: string }>>()
      .notNull()
      .default([]),
    tags: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    embedding: vector({ dimensions: EMBEDDING_DIMENSIONS }),
    searchVector: tsvector().generatedAlwaysAs(
      sql`to_tsvector('english', coalesce(title, '') || ' ' || coalesce(content, ''))`,
    ),
    taskId: text(),
    createdBy: jsonb().$type<{ type: string; id: string }>().notNull(),
    supersededBy: text(),
    reviewBy: ts(),
    expiresAt: ts(),
    createdAt: createdAt(),
    updatedAt: createdAt(),
  },
  (t) => [
    index("memory_scope_idx").on(t.tenantId, t.projectId, t.memoryClass),
    index("memory_search_idx").using("gin", t.searchVector),
  ],
);

export const memoryRetrievals = pgTable("memory_retrievals", {
  id: id(),
  tenantId: tenantId(),
  projectId: text(),
  taskId: text(),
  agentId: text(),
  query: text().notNull(),
  recordIds: text().array().notNull(),
  scores: jsonb().$type<number[]>().notNull().default([]),
  createdAt: createdAt(),
});

export const knowledgeNodes = pgTable(
  "knowledge_nodes",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text().notNull(),
    nodeType: text().notNull(),
    key: text().notNull(),
    label: text().notNull(),
    properties: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: createdAt(),
  },
  (t) => [uniqueIndex("knowledge_nodes_key").on(t.tenantId, t.projectId, t.nodeType, t.key)],
);

export const knowledgeEdges = pgTable(
  "knowledge_edges",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text().notNull(),
    fromId: text()
      .notNull()
      .references(() => knowledgeNodes.id),
    toId: text()
      .notNull()
      .references(() => knowledgeNodes.id),
    edgeType: text().notNull(),
    properties: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("knowledge_edges_key").on(t.fromId, t.toId, t.edgeType),
    index("knowledge_edges_to_idx").on(t.toId),
  ],
);

export const decisionRecords = pgTable("decision_records", {
  id: id(),
  tenantId: tenantId(),
  projectId: text().notNull(),
  taskId: text(),
  title: text().notNull(),
  context: text().notNull(),
  decision: text().notNull(),
  consequences: text().notNull().default(""),
  status: text().notNull().default("accepted"),
  supersedes: text(),
  createdBy: jsonb().$type<{ type: string; id: string }>().notNull(),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------- labs

export const researchBriefs = pgTable("research_briefs", {
  id: id(),
  tenantId: tenantId(),
  projectId: text()
    .notNull()
    .references(() => projects.id),
  question: text().notNull(),
  scope: text().notNull().default(""),
  sourcesToInspect: jsonb().$type<string[]>().notNull().default([]),
  expectedOutput: text().notNull(),
  confidenceStandard: text().notNull(),
  status: text().notNull().default("proposed"),
  conclusion: text(),
  taskId: text(),
  dueAt: ts(),
  createdBy: text().notNull(),
  createdAt: createdAt(),
  updatedAt: createdAt(),
});

export const researchSources = pgTable("research_sources", {
  id: id(),
  tenantId: tenantId(),
  briefId: text()
    .notNull()
    .references(() => researchBriefs.id),
  title: text().notNull(),
  publisher: text().notNull().default(""),
  url: text().notNull(),
  publishedAt: text(),
  retrievedAt: createdAt(),
  claimSupported: text().notNull(),
  quality: text().notNull(),
  limitations: text().notNull().default(""),
});

export const researchFindings = pgTable("research_findings", {
  id: id(),
  tenantId: tenantId(),
  briefId: text()
    .notNull()
    .references(() => researchBriefs.id),
  statement: text().notNull(),
  kind: text().notNull(),
  confidence: doublePrecision().notNull(),
  sourceIds: jsonb().$type<string[]>().notNull().default([]),
  contradicts: jsonb().$type<string[]>().notNull().default([]),
  status: text().notNull().default("proposed"),
  createdAt: createdAt(),
});

export const experiments = pgTable("experiments", {
  id: id(),
  tenantId: tenantId(),
  projectId: text()
    .notNull()
    .references(() => projects.id),
  title: text().notNull(),
  hypothesis: text().notNull(),
  control: text().notNull(),
  candidates: jsonb().$type<string[]>().notNull(),
  metrics: jsonb().$type<Array<{ name: string; direction: string; unit: string }>>().notNull(),
  acceptance: jsonb()
    .$type<Array<{ metric: string; minImprovementPct: number; maxRegressionPct: number }>>()
    .notNull(),
  stoppingCriteria: text().notNull(),
  benchmark: jsonb().$type<{ command: string; repetitions: number }>(),
  status: text().notNull().default("defined"),
  conclusion: jsonb().$type<Record<string, unknown>>(),
  createdBy: text().notNull(),
  createdAt: createdAt(),
  updatedAt: createdAt(),
});

/** Immutable: re-running an experiment adds runs, it never edits them. */
export const experimentRuns = pgTable(
  "experiment_runs",
  {
    id: id(),
    tenantId: tenantId(),
    experimentId: text()
      .notNull()
      .references(() => experiments.id),
    variant: text().notNull(),
    metrics: jsonb().$type<Record<string, number>>().notNull(),
    environmentFingerprint: text().notNull().default(""),
    commitSha: text().notNull().default(""),
    notes: text().notNull().default(""),
    createdAt: createdAt(),
  },
  (t) => [index("experiment_runs_experiment_idx").on(t.experimentId)],
);

export const benchmarkCases = pgTable("benchmark_cases", {
  id: id(),
  tenantId: tenantId(),
  suite: text().notNull(),
  title: text().notNull(),
  input: jsonb().$type<Record<string, unknown>>().notNull(),
  expected: jsonb().$type<Record<string, unknown>>().notNull(),
  difficulty: text().notNull().default("medium"),
  rubric: text().notNull(),
  createdAt: createdAt(),
});

export const evaluationRuns = pgTable("evaluation_runs", {
  id: id(),
  tenantId: tenantId(),
  suite: text().notNull(),
  agentId: text().notNull(),
  agentVersion: integer().notNull(),
  configuration: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  status: text().notNull(),
  scores: jsonb().$type<Record<string, number>>().notNull().default({}),
  costUsd: money().notNull().default(0),
  createdBy: text().notNull(),
  createdAt: createdAt(),
  finishedAt: ts(),
});

export const evaluationResults = pgTable("evaluation_results", {
  id: id(),
  tenantId: tenantId(),
  runId: text()
    .notNull()
    .references(() => evaluationRuns.id),
  caseId: text()
    .notNull()
    .references(() => benchmarkCases.id),
  score: doublePrecision().notNull(),
  passed: boolean().notNull(),
  grader: text().notNull(),
  notes: text().notNull().default(""),
  costUsd: money().notNull().default(0),
  latencyMs: integer().notNull().default(0),
  createdAt: createdAt(),
});

export const simulationRuns = pgTable("simulation_runs", {
  id: id(),
  tenantId: tenantId(),
  name: text().notNull(),
  config: jsonb().$type<Record<string, unknown>>().notNull(),
  results: jsonb().$type<Record<string, unknown>>().notNull(),
  seed: integer().notNull(),
  createdBy: text().notNull(),
  createdAt: createdAt(),
});

export const improvementProposals = pgTable("improvement_proposals", {
  id: id(),
  tenantId: tenantId(),
  title: text().notNull(),
  area: text().notNull(),
  hypothesis: text().notNull(),
  evidence: jsonb().$type<unknown[]>().notNull().default([]),
  expectedSavingsUsd: money(),
  regressionImpact: text().notNull().default(""),
  status: text().notNull().default("proposed"),
  candidateBranch: text(),
  evaluationRunId: text(),
  createdBy: jsonb().$type<{ type: string; id: string }>().notNull(),
  decidedBy: text(),
  decidedAt: ts(),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------- quality

export const testRuns = pgTable(
  "test_runs",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text()
      .notNull()
      .references(() => projects.id),
    taskId: text(),
    workflowId: text(),
    commitSha: text().notNull().default(""),
    command: text().notNull(),
    runnerImage: text().notNull(),
    environmentFingerprint: text().notNull(),
    status: text().notNull(),
    exitCode: integer(),
    passed: integer().notNull().default(0),
    failed: integer().notNull().default(0),
    skipped: integer().notNull().default(0),
    durationMs: integer().notNull().default(0),
    outputArtefactId: text(),
    failures: jsonb().$type<Array<{ name: string; message: string }>>().notNull().default([]),
    createdAt: createdAt(),
  },
  (t) => [index("test_runs_project_idx").on(t.tenantId, t.projectId, t.createdAt)],
);

export const defects = pgTable(
  "defects",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text()
      .notNull()
      .references(() => projects.id),
    title: text().notNull(),
    severity: text().notNull(),
    confidence: doublePrecision().notNull(),
    status: text().notNull().default("open"),
    reproductionSteps: jsonb().$type<string[]>().notNull(),
    affectedVersion: text().notNull().default(""),
    evidence: jsonb().$type<Array<{ kind: string; ref: string; detail?: string }>>().notNull().default([]),
    signalFingerprint: text(),
    duplicateOf: text(),
    regressionTestRef: text(),
    fixTaskId: text(),
    createdAt: createdAt(),
    updatedAt: createdAt(),
    closedAt: ts(),
  },
  (t) => [index("defects_project_idx").on(t.tenantId, t.projectId, t.status)],
);

export const reviewFindings = pgTable("review_findings", {
  id: id(),
  tenantId: tenantId(),
  projectId: text().notNull(),
  taskId: text().notNull(),
  reviewerAgentId: text().notNull(),
  severity: text().notNull(),
  file: text(),
  line: integer(),
  message: text().notNull(),
  status: text().notNull().default("open"),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------- audit, events, operations

/** Append-only. A trigger refuses UPDATE and DELETE; inserts notify the realtime gateway. */
export const events = pgTable(
  "events",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text(),
    workflowId: text(),
    taskId: text(),
    eventType: text().notNull(),
    actor: jsonb().$type<{ type: string; id: string; name?: string }>().notNull(),
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    correlationId: text(),
    occurredAt: createdAt(),
  },
  (t) => [
    index("events_tenant_time_idx").on(t.tenantId, t.occurredAt),
    index("events_project_time_idx").on(t.projectId, t.occurredAt),
    index("events_task_idx").on(t.taskId),
    index("events_type_idx").on(t.tenantId, t.eventType, t.occurredAt),
  ],
);

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    tenantId: tenantId(),
    key: text().notNull(),
    scope: text().notNull(),
    requestHash: text().notNull(),
    response: jsonb().$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.scope, t.key] })],
);

export const alerts = pgTable(
  "alerts",
  {
    id: id(),
    tenantId: tenantId(),
    projectId: text(),
    kind: text().notNull(),
    severity: text().notNull(),
    message: text().notNull(),
    fingerprint: text().notNull(),
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    raisedAt: createdAt(),
    resolvedAt: ts(),
  },
  (t) => [
    uniqueIndex("alerts_open_fingerprint_key")
      .on(t.tenantId, t.fingerprint)
      .where(sql`resolved_at IS NULL`),
  ],
);

export const notifications = pgTable("notifications", {
  id: id(),
  tenantId: tenantId(),
  userId: text(),
  kind: text().notNull(),
  title: text().notNull(),
  body: text().notNull().default(""),
  link: text(),
  readAt: ts(),
  createdAt: createdAt(),
});

export const workerHeartbeats = pgTable("worker_heartbeats", {
  workerId: text().primaryKey(),
  kind: text().notNull(),
  hostname: text().notNull(),
  info: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  startedAt: createdAt(),
  lastSeenAt: createdAt(),
});
