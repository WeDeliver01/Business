# 0001. A Go modular monolith on Postgres

Status: accepted

## Context

The platform covers accounting, banking, procurement, forecasting and reporting for small and medium businesses. Almost every feature writes to or reads from the same ledger, often in one transaction: issuing an invoice posts a journal entry, a bank match updates a reconciliation and a document. The team is small and correctness matters more than independent scaling.

## Decision

One Go service (`services/api`) with a package per domain (`ledger`, `invoicing`, `expenses`, `payments`, `banking`, `reconciliation`, `costing`, `procurement`, `forecasting`, `reports`, `readiness`, `documents`, `identity`, `business`). Packages talk through Go functions inside one database transaction, never over the network. Shared concerns live under `internal/platform` (authorisation, database, HTTP helpers, money, crypto, rate limiting, mail).

Postgres 16 is the only stateful dependency besides object storage. Migrations are plain SQL run by goose at start-up as the owner role.

## Consequences

- A posting and everything that depends on it commit or roll back together; there are no sagas or eventual consistency in financial paths.
- One binary to build, deploy and observe. The API image is about 28 MB on a distroless base.
- Package boundaries are enforced by review, not by the network. A domain that later needs to scale on its own (statement imports, report generation) can be extracted behind the same Go interface.
