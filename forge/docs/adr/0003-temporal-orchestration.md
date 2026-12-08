# ADR 0003: Temporal for durable workflows

Status: accepted

## Context

Engineering work runs for minutes to days, waits on people, and must survive deploys and crashes
without repeating side effects such as pushes or model spend.

## Decision

Workflows run on Temporal. Activities are idempotent or guarded; approvals, pause, resume and
cancel are signals; the workflow's state is queryable for the console.

## Consequences

Restarts resume where they stopped. Workflow code must stay deterministic, so changes that alter
activity order need versioning. Compose runs the single-node dev server; production needs a cluster
or Temporal Cloud.
