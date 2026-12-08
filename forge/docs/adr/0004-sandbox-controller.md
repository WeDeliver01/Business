# ADR 0004: A separate sandbox controller owns Docker

Status: accepted

## Context

Agents run commands in repositories that may be hostile, and the worker holds model keys and
database credentials. Whoever holds the Docker socket is effectively root on the host.

## Decision

Only the sandbox controller talks to Docker. The worker drives it over HTTP signed with HMAC and a
timestamp. Each command runs in a fresh container: non-root, read-only root, no capabilities,
resource limits, no network unless needed, only the workspace mounted, and only allowlisted commands
without shell chaining. A process driver exists for development and is labelled unisolated.

## Consequences

Model output never sits next to the Docker socket or the credentials. The controller host is the
one to harden or isolate. There is no egress proxy yet: sandboxes with network have general
egress.
