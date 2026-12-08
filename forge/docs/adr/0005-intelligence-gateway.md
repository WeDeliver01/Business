# ADR 0005: One gateway for every model call

Status: accepted

## Context

Cost, data exposure and quality are decided per call. Spread across agents, those decisions are
invisible and inconsistent.

## Decision

Every call goes through `IntelligenceGateway`: data-clearance filtering, secret redaction, exact and
semantic caching, routing by workload class from tenant-editable policies, escalation only on measured
failure, budget reservation before the call and full accounting after it. Deterministic steps run
before any model is considered.

## Consequences

Cost per delivered workflow is measurable and the routing is data, so the Cost Analyst agent can
propose changes and the simulation lab can replay history against them. Every provider adapter has to
report usage the same way.
