# ADR 0001: TypeScript monorepo with project references

Status: accepted

## Context

FORGE spans a control plane, a worker, a sandbox controller, a console and a dozen libraries that
share types for tasks, agents, events and the API.

## Decision

One pnpm workspace in TypeScript (ESM, strict, `noUncheckedIndexedAccess`), built with `tsc -b`
project references. Contracts are Zod schemas in `@forge/contracts`, so runtime validation and
static types come from one definition. The console builds separately with Next.js.

## Consequences

A change to a contract fails the build everywhere it matters. One language for agents, tools,
workflows and UI keeps the system readable by the agents that work on it. Cost: no polyglot
services without a contract boundary.
