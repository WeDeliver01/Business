# 0002. Shared schema, tenancy enforced by Postgres row-level security

Status: accepted

## Context

Every business's records must be invisible to every other business. A single missing `WHERE business_id = ...` in application code would leak financial data, and that class of bug is easy to write and hard to spot in review.

## Decision

- All tenants share one schema. Every tenant-owned table has `business_id` and a row-level security policy comparing it with a transaction-local setting (`app.business_id`).
- The API connects as `bos_app`: it owns no tables and has `NOBYPASSRLS`, so policies apply to every query. Migrations run separately as the owner role.
- Each request runs in a transaction that sets the business and user for that transaction only (`set_config(..., true)`), so a pooled connection cannot carry one tenant's scope into the next request.
- Application code still filters by business for clarity and index use; RLS is the guarantee, not the only filter.

## Consequences

- A query that forgets its tenant filter returns nothing rather than another tenant's rows.
- The test suite runs the API as `bos_app` and attempts cross-tenant reads and writes through it. A second test queries as `bos_app` with no business filter at all and asserts that only the scoped business is visible, that nothing is visible without a scope, and that writing a row for another business is refused. The browser suite repeats the cross-tenant check through the web app.
- Tables without tenant data (`users`, `sessions`, `password_resets`, `security_events`) have no policy and are reached only through identity code. See [the ERD](../reference/erd.md#row-level-security).
- Reporting across tenants (for platform operators) needs a separate, audited role; none exists yet.
