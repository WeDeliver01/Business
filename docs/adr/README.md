# Architecture decision records

Each record states one decision, why it was made and what it costs. A superseded decision keeps its file and gains a link to the one that replaced it.

| # | Decision | Status |
|---|---|---|
| [0001](0001-modular-monolith.md) | A Go modular monolith on Postgres | Accepted |
| [0002](0002-tenancy-row-level-security.md) | Shared schema, tenancy enforced by Postgres row-level security | Accepted |
| [0003](0003-ledger-source-of-truth.md) | The double-entry ledger is the only source of financial figures | Accepted |
| [0004](0004-money-representation.md) | Money as integer cents, rates as basis points | Accepted |
| [0005](0005-explainable-figures.md) | Every figure carries a drill descriptor | Accepted |
| [0006](0006-generated-contract.md) | OpenAPI generated from Go types; typed client generated from OpenAPI | Accepted |
| [0007](0007-web-origin-proxy-and-sessions.md) | The browser talks only to the web origin; sessions in HttpOnly cookies | Accepted |
| [0008](0008-deterministic-forecasting.md) | Deterministic, itemised cash forecasting | Accepted |
| [0009](0009-evidence-based-readiness.md) | Readiness scored only from verifiable evidence | Accepted |
| [0010](0010-object-storage-and-email.md) | S3-compatible storage and SMTP email behind small interfaces | Accepted |
| [0011](0011-two-workspaces-one-data-layer.md) | Two workspaces (Business, Finance) over one data layer | Accepted |
| [0012](0012-store-integrations.md) | Online store integrations: pull, push, optional posting | Accepted |
| [0013](0013-business-slugs.md) | Businesses addressed by slug; the API resolves it among the caller's memberships | Accepted |
| [0014](0014-membership-billing.md) | Membership per account, paid by EFT against invoices; a business is read-only when no owner is a member | Accepted |
| [0015](0015-platform-console.md) | Platform console: admins granted on the server, two-step sign-in, accounts and billing but never the books | Accepted |
| [0016](0016-privacy-and-consent.md) | Versioned legal documents and an append-only record of permissions | Accepted |
| [0017](0017-funding-and-the-disclosure-gate.md) | Funding interest first; sharing behind a ten-step gate, legal review and feature flags | Accepted |
| [0018](0018-financial-intelligence-engine.md) | A deterministic financial intelligence engine with a configurable, versioned score | Accepted |
