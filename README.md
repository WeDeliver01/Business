# Business OS

The financial operating system for small and medium businesses: double-entry books, banking and reconciliation, invoicing and expenses, procurement, operations costing, cash forecasting, statements and analysis, and an evidence-based funding-readiness score. Multi-tenant, built for South African businesses (rand, SARS VAT, CIPC, POPIA) and ready for others.

**Every figure explains itself.** Click any number and the ledger lines that produce it open, filtered and totalled to the same amount. Reports are computed from posted journal lines at the moment you ask; nothing is stored that could disagree with the ledger.

## Run it

```bash
cp .env.example .env
```

Replace each `REPLACE` value in `.env` (the file says how to generate them), then:

```bash
docker compose up -d --build --wait
```

Open http://localhost:3000. Emails arrive in Mailpit at http://localhost:8025. For a demo business with a year of history:

```bash
docker compose --profile demo run --rm seed
```

Sign in as `demo@business-os.local`, password `harbour and vine local seed`.

To put it on a server with HTTPS, from a machine that can SSH to it:

```bash
deploy/deploy.sh ubuntu@203.0.113.10 business.example.co.za
```

See the [runbook](docs/operations/runbook.md#one-server-over-ssh) for what it does, DNS and backups.

## What is in the box

| Area | What it does |
|---|---|
| Overview | Cash, runway, revenue, profit, receivables, payables, VAT position and alerts, each opening its detail |
| Finances | Chart of accounts, balance sheet, accounting periods with close and reopen, tax rates |
| Transactions | The general ledger with filters by account, dimension, contact and date; manual journals and reversals |
| Banking | Bank accounts, CSV statement import with layout detection, reconciliation workbench with suggestions |
| Invoices and Expenses | Customers, suppliers, invoices, bills, payments and part payments, direct transactions |
| Operations | Projects, jobs, cost centres, recurring commitments, fixed assets and depreciation |
| Procurement and Suppliers | Requests, quotes and comparison, purchase orders with approval and segregation of duties, goods receipts, catalogue |
| Forecasting | Daily cash forecast from documents and commitments, scenarios, accuracy tracking |
| Reports | Income statement, balance sheet, cash flow, trial balance, VAT, ageing, profitability, break-even; print and snapshots |
| Financial Readiness | A 100-point score from verifiable checks, history, and a printable funding pack |
| Settings | Business profile and controls, team and invitations, role permissions, two-factor sign-in, sessions, documents, audit log |

## How it is built

| | |
|---|---|
| API | Go, chi, pgx; Postgres 16 with row-level security; migrations with goose; OpenAPI 3.1 generated from the handlers' types |
| Web | Next.js, React, TypeScript, Tailwind, TanStack Query, React Hook Form with Zod, Recharts; client generated from the API contract |
| Storage | Any S3-compatible service (VersityGW in the compose stack) |
| Email | Any SMTP relay (Mailpit in the compose stack) |
| Delivery | Distroless API image, standalone Next.js image, Compose, GitHub Actions |

Start with the [architecture overview](docs/architecture/overview.md) and the [decision records](docs/adr/README.md). All documentation is indexed in [docs](docs/README.md).

## Test

```bash
cd services/api && TEST_DATABASE_URL=postgres://postgres:PASSWORD@localhost:5432/postgres go test -race ./...
```

```bash
cd apps/web && npm run typecheck && npm run lint && E2E_BASE_URL=http://localhost:3000 npm run test:e2e
```

CI runs both, regenerates the API contract, the TypeScript client, the permission matrix and the entity diagrams and fails if any of them changed, then builds the images, seeds the demo and runs the browser suite against the running stack.
