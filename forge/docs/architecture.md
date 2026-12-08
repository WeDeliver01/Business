# Architecture

## Shape

```
 browser ──► web (Next.js) ──rewrite /api/v1──► api (NestJS) ──► Postgres (RLS, pgvector)
                                                  │  ▲              ▲
                                     start/signal │  │ LISTEN       │
                                                  ▼  │              │
                                              Temporal ◄──── worker ┘──► Redis (cache, rate limits)
                                                               │
                                                     signed HTTP
                                                               ▼
                                                  sandbox-controller ──► Docker ──► sandbox containers
```

- **api** owns identity, tenancy and every write a person makes. It starts and signals workflows but
  never runs agents.
- **worker** runs Temporal workflows and activities: agents, tools, verification, delivery, and the
  background monitors (stale memory, budgets, alerts).
- **sandbox-controller** is the only process with the Docker socket. Workspaces are cloned there and
  every command runs in a fresh container: non-root, read-only root filesystem, all capabilities
  dropped, CPU, memory and PID limits, and no network unless the command needs a package registry.
- **web** is a client of the API through a same-origin rewrite, so the session cookie stays HttpOnly
  and SameSite=Strict. Live updates arrive over server-sent events.

## Tenancy and access

Every tenant-owned table has row-level security keyed on `app.tenant_id`. The services connect as
`forge_app`, which cannot bypass RLS; each request runs in a transaction that sets the tenant and
user. Sign-in and session lookups go through two `SECURITY DEFINER` functions so they work before the
tenant is known. Within a tenant, viewers and reviewers see only projects they are members of;
engineers and above can create projects; admins and owners see everything.

People have roles (viewer, reviewer, engineer, admin, owner). Agents have permission levels
(observe, experiment, propose, execute). Only a person can change an agent's level, only an owner
can grant execute, and an agent can never raise its own. Protected actions (production deploys,
destroying data, permission and policy changes, secret rotation, merges, budget raises, control plane
releases) always need a person.

## The engineering workflow

`engineeringWorkflow` in `packages/orchestration` is durable: a crash, deploy or restart resumes it
where it stopped.

1. **preparing**: a sandbox is created on a task branch from a pinned commit. The repository is
   profiled deterministically (languages, frameworks, commands, modules, tests, dependencies, CI) and
   the profile is written into the knowledge graph.
2. **planning**: the Project Director produces a dependency-ordered plan of bounded subtasks, each with
   a role, risk level and acceptance criteria.
3. **awaiting_plan_approval**: required when the task or any subtask is high or critical risk, or when
   the project asks for it.
4. **executing**: subtasks run in waves. Writers on the shared branch run one at a time; read-only
   work runs alongside. Each change goes to an independent Code Reviewer (an author never reviews its
   own work), with bounded review cycles.
5. **verifying**: the project's test command runs in the sandbox and its output is parsed
   deterministically. Failing tests or an empty change stop the workflow.
6. **security_review**: for risky work, the Security Reviewer must approve.
7. **awaiting_merge_approval**: a person reviews the diff, test results and agent evidence.
8. **delivering**: a branch is pushed and a pull request opened (GitHub App or token), or for local
   repositories the patch is stored as an artefact.
9. **learning**: an episodic memory is recorded with its evidence, and the delivery (pull request,
   files, covering tests) is linked into the knowledge graph.

Pause, resume and cancel are workflow signals. Budgets are checked before every model call.

## Intelligence Gateway

Every model call goes through `IntelligenceGateway`:

1. **Deterministic first.** Work that needs no model (repository profiling, test parsing, diffing,
   plan scheduling) never reaches it.
2. **Data clearance.** Each provider has a maximum data classification
   (`FORGE_PROVIDER_CLEARANCE`); a project's classification filters which providers can see it.
   Secrets are redacted from prompts.
3. **Cache.** An exact cache keyed on the normalised request, then a semantic cache on embeddings for
   workloads that allow it. Cached responses can be encrypted at rest (`FORGE_CACHE_KEY`).
4. **Routing.** The tenant's routing policy for the workload class (deterministic, routine,
   standard_coding, complex_reasoning, security_sensitive) gives an ordered list of tiers. An agent's
   model policy can narrow it.
5. **Escalation** moves up a tier only on measured failure: a provider error, or output that fails
   schema validation. It is recorded with its reason.
6. **Accounting.** Each request records tokens, cache use, latency, cost and outcome against the task,
   agent and project. The headline metric is cost per delivered workflow, with spend on undelivered
   work shown next to it.

The Intelligence Cost Analyst reads this history and proposes routing changes; proposals go through
the improvements process and are never applied by the agent.

## Memory and the knowledge graph

Collective memory has six classes (working, project, episodic, technical, experimental, procedural).
Agents can only write hypotheses. A person verifies a memory with evidence. Each memory has a review
date; past it, retrieval flags it to agents as due for review. Retrieval is by pgvector similarity within the project.

The knowledge graph links projects, repositories, services, packages, tests, migrations, files,
pull requests and tasks. Impact analysis walks it from any node, for example from a package to every
repository and test it could affect.

## Labs

- **Research**: a brief fixes the question, scope, allowed sources and required confidence. Claims are
  typed (fact, interpretation, assumption, recommendation) and cite sources.
- **Testing**: test runs and defects with reproduction steps; a defect is verified fixed only with a
  passing run.
- **Experiments**: hypothesis, control, candidates, metrics and acceptance thresholds fixed before the
  first run; a recommendation needs enough runs.
- **Simulation**: Monte Carlo forecasts of plans and staffing from measured agent history, and
  what-if analysis of routing policies against past model requests. Seeded, so results reproduce.

## Self-improvement

FORGE proposes changes to itself (routing, prompts, caching, tools) as improvement proposals with a
baseline and an evaluation. An admin decides. Agent definitions are versioned; an edit creates a new
version and widening permissions needs an admin.

## Events and audit

Every state change appends a row to `events`, which the app role cannot update or delete. A trigger
sends `NOTIFY forge_events` with ids only; the API's single `LISTEN` connection fans notifications out
to SSE subscribers, and each event is re-read under the subscriber's own row-level security. Tool
invocations are recorded with their arguments (redacted), result and decision.

## Observability

Structured JSON logs (pino) with request and workflow ids. OpenTelemetry tracing starts when
`OTEL_EXPORTER_OTLP_ENDPOINT` is set. The Infrastructure page shows database, Redis, Temporal, worker
heartbeats and sandboxes.
