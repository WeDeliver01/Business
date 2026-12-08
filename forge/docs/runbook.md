# Runbook

## Services and what they need

| Service            | Needs                                                                            | Port |
| ------------------ | -------------------------------------------------------------------------------- | ---- |
| api                | Postgres (as forge_app), Redis, Temporal, optional sandbox controller for health | 4000 |
| worker             | Postgres, Redis, Temporal, sandbox controller (`SANDBOX_URL`, `SANDBOX_SECRET`)  | none |
| sandbox-controller | Docker socket, `FORGE_SANDBOX_ROOT` at the same path as on the Docker host       | 7070 |
| web                | api, at the URL given as `FORGE_API_URL` when the image was built                | 3000 |

The api, worker and sandbox controller exit within ten seconds of SIGTERM. Workflows survive restarts
of any of them.

## First start

The `bootstrap` service (or `node apps/api/dist/cli/bootstrap.js`) is idempotent. It applies
migrations, sets the `forge_app` password, seeds reference data and routing policies, and creates the
tenant and its owner if missing. Run it again after every upgrade.

## Model providers

Set `ANTHROPIC_API_KEY` and, for embeddings and a second provider, `OPENAI_API_KEY`, then restart the
api and worker. With no key the gateway uses the scripted provider and the console says so. Routing
policies seeded in scripted mode stay scripted: create new policy versions under Intelligence, Routing
policies, after adding keys.

## Delivering to GitHub

Prefer a GitHub App with contents and pull request write on the repositories FORGE works on: set
`GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY` (newlines as `\n` are accepted) and
`GITHUB_APP_INSTALLATION_ID`. `GITHUB_TOKEN` works for a single account. Tokens reach the sandbox
controller only for the clone and are stripped from the remote afterwards.

## Common problems

**The console shows "Signing in" forever, or every request is 500.** The api cannot reach Postgres as
`forge_app`. Check `DATABASE_URL` and that the bootstrap set the same password. The role is
cluster-wide: anything that sets its password (bootstrap, the integration tests) changes it for every
database on that server.

**Live updates stopped.** The api's LISTEN connection retries every two seconds; check the api log for
`event stream unavailable`. Pages still load; they refresh when the stream returns.

**A task fails at preparing with "Checkout failed".** The sandbox controller could not clone. For
`file://` repositories the path must exist inside the controller container and the api needs
`FORGE_ALLOW_LOCAL_REPOS=true`. For GitHub, check the App installation covers the repository.

**Sandbox commands fail with a mount error.** `FORGE_SANDBOX_ROOT` must be the same path inside the
controller and on the Docker host, because the host daemon resolves bind mounts.

**Tasks sit in waiting_for_human.** They are waiting on an approval: see Approvals. Critical risk
needs an admin; the requester can never approve their own request.

**Spend alerts.** Budgets alert at 80% and 100% of a project's monthly budget. Once the next model
call would exceed it, calls for that project are refused (and recorded) until an admin raises the
budget in the project's settings. The tenant has its own monthly budget on top.

## Backups and data

Back up Postgres; it holds everything durable except Temporal's own history. Redis holds only caches
and rate-limit counters and can be lost. In Compose, Temporal's dev server keeps history in a volume;
in production use a Temporal cluster or Temporal Cloud and back that up according to its docs.

## Upgrades

Build the images, run bootstrap (migrations are forward-only and transactional), then restart the
worker before the api. Running workflows continue on the new worker; workflow code changes that alter
the order of activities need Temporal versioning (`patched`) to stay deterministic.

## Production notes

- Put the console behind HTTPS and keep `FORGE_SECURE_COOKIES=true`.
- Run Temporal as a cluster or use Temporal Cloud; the Compose dev server is single-node.
- Give the sandbox controller its own host or VM if you run untrusted repositories: it holds the
  Docker socket. Add an egress proxy that allows only package registries for sandboxes that need
  network.
- Set `FORGE_CACHE_KEY` so cached model responses are encrypted at rest.
- Export traces with `OTEL_EXPORTER_OTLP_ENDPOINT`.
