# ADR 0007: Agents propose memories; people verify them

Status: accepted

## Context

Shared memory makes agents better over time, but a wrong memory repeated with confidence is worse
than none.

## Decision

Agents can only write hypotheses with sources. A person verifies a memory with evidence. Retrieval
labels each memory's status, confidence, age and review date, and treats repository text and memory
as untrusted data, not instructions.

## Consequences

Memory improves slowly and with oversight. Unverified hypotheses are still retrievable, labelled as
such.
