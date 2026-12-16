# Mind my Business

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

See the [runbook](docs/operations/runbook.md#one-server-over-ssh) for what it does, DNS and backups, and for deploying [from GitHub Actions](docs/operations/runbook.md#from-github-actions) instead.

## What is in the box

The app has two workspaces over one set of data. **Business management** is where the business is run day to day. **Financial management** is the accounting system inside it. A switch at the top of the sidebar moves between them, and shared records such as customers and projects link across.

### Business management

| Area | What it does |
|---|---|
| Overview | What needs doing across customers, work, people and operations; my work; a financial snapshot. Every count opens the records behind it |
| Approvals | One inbox for purchase orders and leave waiting on you |
| Customers and pipeline | Leads on a stage board, interactions with follow-up tasks, conversion to a customer without duplicates, a relationship profile per customer |
| Work | Tasks (list and board, checklists, comments), projects with milestones, members and a read-only budget and profitability panel, checklists from templates |
| People | Team directory, employee profiles, teams, leave requests with balances and a calendar, onboarding checklists |
| Operations | Procurement, suppliers, stock quantities with reorder points and stocktakes, an asset register with maintenance, the document library |
| Performance | Sales, delivery, people and upkeep measures, each opening its records |

### Financial management

| Area | What it does |
|---|---|
| Finance overview | Cash, runway, revenue, profit, receivables, payables, VAT position and alerts, each opening its detail |
| Invoices and receipts | Customers' accounts, invoices, payments and part payments |
| Bills and expenses | Suppliers' bills, direct transactions |
| Banking and reconciliation | Bank accounts, CSV statement import with layout detection, reconciliation workbench with suggestions |
| Transactions | The general ledger with filters by account, dimension, contact and date; manual journals and reversals |
| Accounting and VAT | Chart of accounts, balance sheet, accounting periods with close and reopen, tax rates |
| Costing and fixed assets | Projects, jobs, cost centres, recurring commitments, fixed assets and depreciation |
| Financial reports | Income statement, balance sheet, cash flow, trial balance, VAT, ageing, profitability, break-even; print and snapshots |
| Forecasting | Daily cash forecast from documents and commitments, scenarios, accuracy tracking |
| Financial readiness | A 100-point score from verifiable checks, history, and a printable funding pack |

Settings (business profile and controls, team and invitations, role permissions, two-factor sign-in, sessions, membership and billing, audit log) are shared by both.

### Membership

A 14-day free trial, then R99 a month or R1999 once for lifetime access. No tiers: members get everything, for every business they own and everyone they invite. **Pay for membership** issues an invoice to pay by EFT with its own reference; a platform administrator records the payment and the membership is extended at once. Each account has a billing section with its invoices, payments and renewal. When no owner of a business is a member, the business becomes read-only: nothing is lost, and everything can still be viewed and exported. See the [runbook](docs/operations/runbook.md#membership-payments) to set up the bank details and confirm payments.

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
