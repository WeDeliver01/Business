# ADR 0008: A labelled scripted provider when no model key is set

Status: accepted

## Context

FORGE must be installable, testable in CI and demonstrable without spending on model calls, without
pretending to be smarter than it is.

## Decision

With no provider key, routing uses a scripted provider that returns schema-valid output for a demo
playbook. It is priced as a small model so accounting works, and the console marks it on every
page.

## Consequences

Every path (planning, tools, sandboxes, tests, review, approvals, delivery, cost) runs end to end in
tests and in Compose. The scripted provider handles one real playbook well; other tasks get generic
plans.
