# ADR 0002: Postgres with row-level security as the tenancy boundary

Status: accepted

## Context

Every query must stay inside one tenant, and within it, inside the projects a member can see.
Application-level filters alone fail open when one is forgotten.

## Decision

All tenant data lives in Postgres with row-level security keyed on `app.tenant_id`. Services
connect as `forge_app`, which cannot bypass RLS, and set the tenant per transaction. Sign-in uses two
`SECURITY DEFINER` lookup functions. The schema is Drizzle; security (roles, policies, triggers,
the append-only event log) is a hand-written SQL migration. Embeddings use pgvector in the same
database.

## Consequences

A missing filter returns nothing instead of another tenant's data; the integration tests check
cross-tenant isolation through the API. One database to back up. Project-level visibility is still
enforced in the API (`accessibleProjectIds`), not by RLS.
