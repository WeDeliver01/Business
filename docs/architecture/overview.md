# Architecture overview

Mind your Business is a multi-tenant finance platform for small and medium businesses: double-entry bookkeeping, banking and reconciliation, invoicing and expenses, procurement, operations costing, cash forecasting, reporting and a funding-readiness assessment. Every figure it shows can be opened to the ledger lines behind it.

## Components

```mermaid
flowchart LR
  browser[Browser] -->|HTTPS, one origin| web[Web: Next.js<br/>pages + /api proxy]
  web -->|/api/* rewrite| api[API: Go<br/>chi, pgx]
  api -->|bos_app role<br/>row-level security| db[(Postgres 16)]
  api -->|S3 API| store[(Object storage<br/>documents)]
  api -->|SMTP| mail[Mail relay]
  migr[api migrate<br/>owner role] -.->|goose| db
```

| Part | Path | Notes |
|---|---|---|
| API | `services/api` | One Go binary. Domain packages under `internal/`, shared platform code under `internal/platform`. Serves `/healthz`, `/readyz` and `/api/v1/*`, including its own OpenAPI document at `/api/v1/openapi.json` |
| Migrations | `services/api/migrations` | Plain SQL, embedded in the binary, applied at start-up as the owner role (or with `api migrate`) |
| Web | `apps/web` | Next.js App Router, React 19, Tailwind 4, TanStack Query, React Hook Form with Zod, Recharts. Calls the API through a client generated from the OpenAPI document |
| Deployment | `compose.yaml`, `deploy/` | Postgres, S3-compatible storage, mail catcher, API, web. See the [runbook](../operations/runbook.md) |

## A request

```mermaid
sequenceDiagram
  participant B as Browser
  participant W as Web server
  participant A as API
  participant P as Postgres
  B->>W: POST /api/v1/businesses/{id}/invoices (cookie, X-Requested-With)
  W->>A: proxied unchanged
  A->>A: request id, rate limit, authenticate cookie, CSRF header check
  A->>P: BEGIN, then set app.business_id and app.user_id for this transaction
  A->>P: load membership and role grants, require sales.manage
  A->>P: validate, insert invoice, post balanced journal entry, audit log
  A->>P: COMMIT
  A-->>B: 201 invoice with totals and drill descriptors
```

Errors use one envelope: `{"error": {"code", "message", "fields", "request_id"}}`. Validation errors name the field so the web form can show them in place; the request id ties a user's report to the structured log line.

## Domain packages

| Package | Owns |
|---|---|
| `identity` | Users, sign-in, sessions and refresh rotation, two-factor sign-in, password reset |
| `business` | Businesses, members, invitations, role grants, settings; refuses changes to a business no owner's membership covers |
| `billing` | Membership: trial, EFT invoices, payments recorded by platform administrators, renewal reminders |
| `ledger` | Chart of accounts, tax rates, journal posting and reversal, periods, opening balances |
| `invoicing`, `expenses`, `payments`, `contacts`, `doclines` | Customers, suppliers, invoices, bills, direct transactions, payments and allocations |
| `banking`, `reconciliation` | Bank accounts, statement import (CSV with layout detection), suggestions, matching, transfers |
| `costing` | Products, cost centres, projects, jobs, recurring commitments, fixed assets and depreciation |
| `procurement` | Purchase requests, supplier quotes, purchase orders, approvals, goods receipts, billing from orders |
| `forecasting` | Cash forecast engine, scenarios, snapshots, accuracy |
| `reports` | Dashboard and every statement and analysis, snapshots |
| `readiness` | Readiness checks, score history, funding pack |
| `documents` | Uploads, storage drivers, links to records |
| `privacy` | Versioned legal documents, processing purposes and lawful bases, the append-only permission record, policy update notices, privacy requests, incidents, retention schedule ([ADR 0016](../adr/0016-privacy-and-consent.md)) |
| `intelligence` | Financial intelligence engine: metrics with provenance, the configurable health score, funding readiness, stored assessments ([ADR 0018](../adr/0018-financial-intelligence-engine.md)) |
| `funding` | Funding interest, the console funding desk, providers and opportunities, sharing authorisations, the disclosure gate and the financial data package ([ADR 0017](../adr/0017-funding-and-the-disclosure-gate.md)) |

## Cross-cutting rules

- **Tenancy**: [ADR 0002](../adr/0002-tenancy-row-level-security.md).
- **Ledger as the source of truth**: [ADR 0003](../adr/0003-ledger-source-of-truth.md).
- **Money**: [ADR 0004](../adr/0004-money-representation.md).
- **Explainable figures**: [ADR 0005](../adr/0005-explainable-figures.md).
- **Contract**: [ADR 0006](../adr/0006-generated-contract.md).
- **Sessions and CSRF**: [ADR 0007](../adr/0007-web-origin-proxy-and-sessions.md).
- **Audit**: every change to financial records, members, roles and settings writes an audit log row in the same transaction (who, what, before and after where relevant), visible under Settings, Audit log.
- **Idempotency**: manual journal posting accepts an idempotency key, so a retried request after a network failure does not post twice. Documents are protected by their own state (an issued invoice cannot be issued again).
- **Permissions**: checked on every route from the member's role grants; the web app hides actions the member cannot take. See the [permission matrix](../reference/permissions.md).

## Design system

Plus Jakarta Sans; a navy and warm-sand palette from the Stitch / Material 3 token set; no gradients; depth from hairline borders and soft ambient shadows. Status colours meet 4.5:1 contrast for text and are always paired with an icon or a word. Chart colours are a separate set chosen to stay distinguishable for common colour-vision deficiencies. Desktop first, checked at 1440, 1024 and 390 pixels wide with no horizontal overflow. Reports print cleanly.
