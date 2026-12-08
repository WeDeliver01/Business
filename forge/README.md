# FORGE

An autonomous engineering operating system. A workforce of specialised agents takes typed,
budgeted tasks and works through plan, build, review, verify and approve on real repositories,
in isolated sandboxes. People decide anything consequential; every action is audited.

```
apps/
  api/                 NestJS control plane: auth, projects, tasks, approvals, labs, intelligence, audit, SSE
  worker/              Temporal worker: runs workflows and activities, agents, monitors
  sandbox-controller/  The only process that drives Docker; the worker reaches it over signed HTTP
  web/                 Next.js operations console
packages/
  contracts/           Zod schemas and types shared by everything (tasks, agents, events, API)
  policy/              Governance: permission levels, approval rules, protected actions, redaction
  database/            Drizzle schema, SQL migrations, row-level security, the append-only event log
  intelligence/        Intelligence Gateway: routing, escalation, caching, budgets, providers, pricing
  memory/              Collective memory (pgvector) and the knowledge graph
  sandbox/             Workspaces, command allowlist, Docker and process drivers, controller server and client
  tools/               Tool registry and gateway: every tool call is authorised, rate limited and recorded
  agent-runtime/       Agent catalogue, the agent loop, output validation, the scripted demo brain
  orchestration/       Temporal workflow definitions (engineering and single-agent)
  simulation/          Monte Carlo workforce and plan forecasts, routing what-if
  observability/       Structured logs and OpenTelemetry tracing
  platform/            Wires configuration into the shared services
tests/integration/     End-to-end tests against real Postgres, Redis, Temporal and Docker
infra/docker/          Images for the services and for sandboxes
docs/                  Architecture, decisions (ADRs) and the runbook
```

## Run it with Docker Compose

```bash
cp .env.example .env
```

Fill in the passwords, `SANDBOX_SECRET` (`openssl rand -hex 32`) and the owner's email and password,
then:

```bash
docker compose up --build
```

The console is on http://localhost:3000 and the product page on http://localhost:3000/welcome. Sign in
as the owner from `.env`. Behind plain HTTP set
`FORGE_SECURE_COOKIES=false`, or the browser will not keep the session cookie.

Without `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, FORGE runs on a scripted provider. The console
labels it as such everywhere: it exercises every path (planning, tools, sandboxes, tests, review,
approvals, delivery, cost accounting) without model reasoning.

## Develop

Needs Node 22, pnpm 10, Docker, Postgres 16 with pgvector, Redis and the Temporal CLI.

```bash
pnpm install
```

```bash
pnpm exec tsc -b
```

```bash
temporal server start-dev --headless
```

```bash
MIGRATE_DATABASE_URL=postgres://postgres:PASSWORD@localhost:5432/forge FORGE_APP_DB_PASSWORD=forge-app-dev FORGE_OWNER_EMAIL=owner@forge.local FORGE_OWNER_PASSWORD=change-me-please FORGE_DEMO_REPO_DIR=/tmp/forge-demo node apps/api/dist/cli/bootstrap.js
```

```bash
FORGE_ALLOW_PROCESS_SANDBOX=true node apps/worker/dist/main.js
```

```bash
FORGE_SECURE_COOKIES=false FORGE_ALLOW_LOCAL_REPOS=true node apps/api/dist/main.js
```

```bash
pnpm --filter @forge/web dev
```

`FORGE_ALLOW_PROCESS_SANDBOX` runs sandbox commands as plain processes with no isolation. It is for
development on a trusted machine only; without it the worker uses Docker.

## Checks

```bash
pnpm lint && pnpm format:check && pnpm exec tsc -b && pnpm test
```

Integration tests create a database per file on the server in `TEST_DATABASE_URL` (default
`postgres://postgres:forge-dev@localhost:5432/postgres`), and need Redis and a Temporal dev server on
`localhost:7233`. Docker isolation tests run when Docker is available and the `forge-sandbox:latest`
image exists:

```bash
docker build -f infra/docker/sandbox.Dockerfile -t forge-sandbox:latest infra/docker
```

See [docs/architecture.md](docs/architecture.md), [docs/runbook.md](docs/runbook.md) and
[docs/adr](docs/adr).
