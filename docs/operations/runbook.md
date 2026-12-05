# Runbook

How to run, deploy, back up, upgrade and troubleshoot Business OS.

## Run it locally

Requirements: Docker with Compose v2.

```bash
cp .env.example .env
```

Replace every `REPLACE` in `.env`. The file explains how to generate each value; hex secrets keep connection URLs valid. For plain `http://localhost` the defaults work as they are: browsers accept Secure cookies on localhost.

```bash
docker compose up -d --build --wait
```

Open http://localhost:3000 and register. Emails (invitations, password resets) appear in Mailpit at http://localhost:8025.

To load the fictional demo business, Harbour & Vine, with a year of history:

```bash
docker compose --profile demo run --rm seed
```

Then sign in as `demo@business-os.local` with the password `harbour and vine local seed`. The demo is for local use only: never seed a production database.

### Developing without containers

```bash
cd services/api && DATABASE_URL=postgres://bos_app:...@localhost:5432/business_os MIGRATE_DATABASE_URL=postgres://postgres:...@localhost:5432/business_os go run ./cmd/api
```

```bash
cd apps/web && npm ci && API_URL=http://localhost:8080 npm run dev
```

The `bos_app` role must exist first; `deploy/postgres/01-app-role.sh` shows the statement.

## Configuration

The API reads its environment once at start-up (`internal/platform/config`). In production (`APP_ENV=production` or `staging`) it refuses to start without a strong `APP_SECRET` and an `APP_ENCRYPTION_KEY`.

| Variable | Default | Purpose |
|---|---|---|
| `APP_ENV` | `development` | `production` or `staging` turns on the secret checks and Secure cookies |
| `HTTP_ADDR` | `:8080` | Listen address |
| `PUBLIC_URL` | `http://localhost:3000` | Address people open; used in emailed links |
| `DATABASE_URL` | required | Run-time connection as `bos_app` (no ownership, no RLS bypass) |
| `MIGRATE_DATABASE_URL` | `DATABASE_URL` | Owner connection for migrations |
| `MIGRATE_ON_START` | `true` | Set `false` to run migrations as a separate step (`api migrate`) |
| `APP_SECRET` | dev value | Signs access and two-factor tokens; at least 32 characters |
| `APP_ENCRYPTION_KEY` | dev value | 32 bytes, base64; encrypts two-factor seeds at rest |
| `ACCESS_TOKEN_TTL`, `REFRESH_TOKEN_TTL` | `15m`, `720h` | Session lifetimes |
| `COOKIE_SECURE` | on in production | Secure flag on session cookies |
| `TRUST_PROXY` | `false` | Use `X-Forwarded-For` for client IPs (rate limits, audit). Only behind a proxy you control |
| `AUTH_RATE_PER_MIN`, `AUTH_RATE_BURST` | `20`, `10` | Per-IP limit on sign-in and registration |
| `STORAGE_DRIVER` | `local` | `local` (directory `STORAGE_DIR`) or `s3` |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION`, `S3_USE_SSL` | | Object storage; the bucket is created on first start |
| `MAX_UPLOAD_BYTES` | 20 MiB | Largest accepted upload |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USERNAME`, `SMTP_PASSWORD`, `MAIL_FROM` | unset, `587` | Email relay. Unset: emails are logged (recipient and subject only) and not delivered |

The web image takes one build argument, `API_URL` (default `http://api:8080`): Next.js resolves its `/api` rewrite at build time.

## Deploy to production

The compose file is a complete single-host deployment. For production:

1. **TLS in front of the web container.** Terminate HTTPS at a reverse proxy or load balancer and forward to `web:3000`. Set `PUBLIC_URL` to the https address and keep `COOKIE_SECURE=true`. Do not publish the API or Postgres ports.
2. **Managed Postgres** if you can: version 16 or later, with point-in-time recovery. Create the `bos_app` role as in `deploy/postgres/01-app-role.sh` and point the two URLs at it. Use `sslmode=require` or stricter.
3. **Object storage**: any S3 service. Set `S3_ENDPOINT` (host only, for example `s3.af-south-1.amazonaws.com`), `S3_USE_SSL=true`, bucket, region and keys scoped to that bucket. Remove the `storage` service.
4. **Email**: your provider's SMTP relay in `SMTP_*` and a verified `MAIL_FROM`. Remove the `mail` service.
5. **Secrets** from your platform's secret store, not a file in the repository. Back up `APP_ENCRYPTION_KEY` with the database backups: without it, two-factor seeds cannot be read.
6. **Version** images with `VERSION` (the API logs it at start-up) and deploy by tag.

Health checks: `GET /healthz` (process up) and `GET /readyz` (database reachable) on the API; the web container checks its own `/login`. The API image has no shell, so its container health check runs `/api healthcheck`.

## Back up and restore

Back up three things together: the database, the object storage bucket and the secrets.

```bash
docker compose exec -T postgres pg_dump -U postgres -Fc business_os > business_os-$(date +%F).dump
```

```bash
docker compose exec -T postgres pg_restore -U postgres -d business_os --clean --if-exists < business_os-YYYY-MM-DD.dump
```

Restore into a scratch database at least once a quarter and open the app against it: a backup that has not been restored is not a backup. Ledger tables are append-only (corrections are reversals), so a point-in-time restore loses only what was posted after that point.

## Upgrade

1. Read the release notes for migrations.
2. Back up.
3. Deploy the new images. By default the API applies pending migrations at start-up, inside a transaction per migration.
4. With more than one API instance, set `MIGRATE_ON_START=false` and run `docker compose run --rm api migrate` once before rolling the instances.

Migrations are forward-only. To roll back a release, restore the backup taken in step 2.

## Rotate secrets

| Secret | How | Effect |
|---|---|---|
| `APP_SECRET` | Replace and restart | Every access token becomes invalid; browsers refresh silently. Two-factor sign-ins in progress must restart |
| Database passwords | `ALTER ROLE ... PASSWORD`, update the URLs, restart | None |
| S3 keys, SMTP password | Issue new keys at the provider, update, restart, revoke the old ones | None |
| `APP_ENCRYPTION_KEY` | Not supported yet ([backlog](../product/backlog.md) item 4) | Replacing it makes existing two-factor seeds unreadable; affected users would need two-factor reset |

## Observe

The API logs one JSON line per request: method, path, status, bytes, duration, request id and client IP. Errors returned to clients carry the same `request_id`, so a user's screenshot of an error finds its log line. Security events (sign-ins, refresh-token reuse, two-factor changes) are stored in `security_events`; business changes in `audit_logs`, visible to permitted members under Settings, Audit log.

## Troubleshoot

| Symptom | Cause and fix |
|---|---|
| API exits with `APP_SECRET must be at least 32 characters in production` | Set a real secret (`openssl rand -hex 32`) |
| API exits with `object storage at ...` | Storage unreachable or keys wrong. Start-up stops rather than failing every upload later |
| Signed in, then immediately signed out on a non-localhost http address | Secure cookies over plain HTTP. Use HTTPS, or `COOKIE_SECURE=false` for a private test host only |
| `missing X-Requested-With header` (403) | A cookie-authenticated write without the CSRF header. The web app sends it; scripts should use a bearer token instead |
| `429 Too Many Requests` on sign-in | Per-IP auth rate limit. Behind a proxy, set `TRUST_PROXY=true` so each client counts separately |
| Invitations or resets never arrive | `SMTP_HOST` unset (the API logs a warning at start-up) or the relay rejected the sender. Check the API log line for the send |
| Image build fails with `x509: certificate signed by unknown authority` | A TLS-inspecting proxy. Build with its CA as a secret: `docker build --secret id=ca,src=proxy-ca.pem` (compose: `build.secrets`) |
| Image build fails with `429 Too Many Requests` from Docker Hub | Anonymous pull limits. Sign in (`docker login`) or use a mirror: set `GO_IMAGE` and `NODE_IMAGE` in `.env`, for example `mirror.gcr.io/library/golang:1.26-alpine` |
| A figure looks wrong | Click it. Every figure opens the ledger lines that produce it; compare with the [calculation reference](../reference/calculations.md) |

## Test

| Suite | Command | Needs |
|---|---|---|
| API unit and integration (ledger, tenancy, flows, contract) | `cd services/api && TEST_DATABASE_URL=postgres://postgres:...@localhost:5432/postgres go test -race ./...` | Postgres; each test creates and drops its own database |
| Web types and lint | `cd apps/web && npm run typecheck && npm run lint` | |
| Browser | `cd apps/web && E2E_BASE_URL=http://localhost:3000 npm run test:e2e` | The compose stack, seeded, with Mailpit on 8025 |
| Contract and docs drift | see `.github/workflows/ci.yml` | |
