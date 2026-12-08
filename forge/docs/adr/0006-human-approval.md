# ADR 0006: People approve consequential actions; agents never self-approve

Status: accepted

## Context

Autonomy is useful only if its failures are bounded. The risky moments are executing a plan,
delivering code, and changing permissions, policy, budgets or production.

## Decision

Plans with high or critical risk and every delivery wait for a person. Protected actions always
need a person. Requesters cannot approve their own requests, critical risk needs an admin, and every
decision needs a written reason recorded in the audit log. Code authors never review their own
changes.

## Consequences

Throughput is bounded by reviewers. The console puts the evidence (plan, diff, tests, agent
confidence) next to each decision to keep that fast.
