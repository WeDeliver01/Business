# Runbook

How to run, deploy, back up, upgrade and troubleshoot Mind my Business.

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
| `STORE_SYNC_INTERVAL` | `15m` | How often connected WooCommerce and Shopify stores are read; `0` turns scheduled syncs off |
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
| `BILLING_SELLER_NAME` | `Mind my Business` | Who membership invoices are from |
| `BILLING_SELLER_ADDRESS`, `BILLING_SELLER_REGISTRATION_NUMBER` | unset | Printed on membership invoices when set |
| `BILLING_VAT_NUMBER` | unset | Set: membership invoices are tax invoices with 15% VAT included in the price |
| `BILLING_BANK_NAME`, `BILLING_BANK_ACCOUNT_HOLDER`, `BILLING_BANK_ACCOUNT_NUMBER`, `BILLING_BANK_BRANCH_CODE`, `BILLING_BANK_ACCOUNT_TYPE` | unset | The account members pay into by EFT. Until the first four are set, members are told bank details are not set up yet |
| `BILLING_EMAIL` | unset | Where members send proof of payment; also told of each new membership invoice |
| `PRIVACY_EMAIL` | `BILLING_EMAIL` | The Information Officer's address, shown on legal documents and in privacy emails; told of new privacy requests |
| `FEATURES` | empty | Comma-separated held-back capabilities: `funding_marketplace`, `third_party_sharing`, `provider_integrations` (needs `third_party_sharing`). Unknown names stop the API from starting. See [release controls](#release-controls) |

The web image takes one build argument, `API_URL` (default `http://api:8080`): Next.js resolves its `/api` rewrite at build time.

## Deploy to production

### One server over SSH

For a single Linux server with Docker Engine and the compose plugin (2 GB of memory or swap for the web build), from a checkout on any machine that can SSH to it:

```bash
deploy/deploy.sh ubuntu@203.0.113.10 business.example.co.za
```

It sends the committed code (`git archive HEAD`, never `.env`) to `~/business-os`, keeps the previous release in `~/business-os.previous`, and runs `deploy/server-up.sh` there, which:

1. On the first run writes `.env` with generated secrets (mode 600) and `PUBLIC_URL=https://<domain>`. Later runs keep it. If there is no `.env` but the server already has this project's database volume (an install started from another folder), it stops and prints the `cp` command for the `.env` that created that database: new secrets would not open it.
2. Chooses how HTTPS is served and saves the choice as `COMPOSE_PROFILES` in `.env`. With ports 80 and 443 free it starts the `https` profile: Caddy with a Let's Encrypt certificate it renews itself. With another web server on them it leaves that server alone and prints the nginx or Caddy block that proxies to the app on `127.0.0.1:WEB_PORT`.
3. Builds and starts the stack, waits for every health check, and checks the API, the web server and the certificate.

Before the first run, point the domain's A record at the server's public IP and open ports 80 and 443 in any cloud firewall: the certificate is issued over them. Run the same command to deploy each new commit. Without `SMTP_*` in the server's `.env`, invitations and resets go to Mailpit on the server; the deploy output says how to open it over SSH. `--demo` loads the demo business, whose password is published in the README: use it only on a server nobody else can reach, or change that password straight after.

`deploy/backup.sh` on the server writes the database, the documents and `.env` to `~/business-os-backups` and keeps the last 14; its header has the cron line. Copy those backups off the server.

### From GitHub Actions

The **Deploy** workflow runs the same `deploy/deploy.sh` from GitHub, so a deploy needs no machine with SSH access. Start it from the Actions tab: Deploy, Run workflow, branch `main`. It deploys the commit at the head of `main`, refuses one whose CI has not passed, and finishes by loading `https://<domain>/login`. Only one deploy runs at a time.

One-time setup, from a machine that already deploys with `deploy/deploy.sh` (Git Bash on Windows works):

1. Make a key for GitHub alone, with no passphrase, and let it log in to the server:

   ```bash
   ssh-keygen -t ed25519 -N "" -C github-deploy -f github-deploy
   ```

   ```bash
   ssh-copy-id -i github-deploy.pub ubuntu@203.0.113.10
   ```

   Without `ssh-copy-id`, append `github-deploy.pub` to `~/.ssh/authorized_keys` on the server. The login must reach Docker without a password (it is in the `docker` group, or has passwordless sudo): the workflow has no terminal to type one into.
2. Copy the server's host key from this machine's `known_hosts`, which you already trust:

   ```bash
   ssh-keygen -F 203.0.113.10
   ```

   Use the lines it prints that do not start with `#`. If it prints nothing, read the key on the server itself (`cat /etc/ssh/ssh_host_ed25519_key.pub`) and write it as `203.0.113.10 ssh-ed25519 AAAA...`.
3. In the repository's Settings, Environments, create `production` (add yourself as a required reviewer if every deploy should wait for approval) and add:

   | Kind | Name | Value |
   |---|---|---|
   | Secret | `DEPLOY_SSH_KEY` | the whole of the `github-deploy` file (the private key) |
   | Secret | `DEPLOY_KNOWN_HOSTS` | the line or lines from step 2 |
   | Variable | `DEPLOY_TARGET` | the login and server, such as `ubuntu@203.0.113.10` |
   | Variable | `DEPLOY_DOMAIN` | the site's host name, such as `business.example.co.za` |

   Then delete the local `github-deploy` file: the private key now lives only in the secret. To revoke it, remove its line (it ends in `github-deploy`) from the server's `authorized_keys`.

The server must accept SSH on port 22 from GitHub's runners. The workflow never passes `--demo`.

### Other platforms

The compose file is a complete single-host deployment. Elsewhere:

1. **TLS in front of the web container.** Terminate HTTPS at a reverse proxy or load balancer and forward to `web:3000`. Set `PUBLIC_URL` to the https address and keep `COOKIE_SECURE=true`. Do not publish the API or Postgres ports.
2. **Managed Postgres** if you can: version 16 or later, with point-in-time recovery. Create the `bos_app` role as in `deploy/postgres/01-app-role.sh` and point the two URLs at it. Use `sslmode=require` or stricter.
3. **Object storage**: any S3 service. Set `S3_ENDPOINT` (host only, for example `s3.af-south-1.amazonaws.com`), `S3_USE_SSL=true`, bucket, region and keys scoped to that bucket. Remove the `storage` service.
4. **Email**: your provider's SMTP relay in `SMTP_*` and a verified `MAIL_FROM`. Remove the `mail` service.
5. **Secrets** from your platform's secret store, not a file in the repository. Back up `APP_ENCRYPTION_KEY` with the database backups: without it, two-factor seeds cannot be read.
6. **Version** images with `VERSION` (the API logs it at start-up) and deploy by tag.

Health checks: `GET /healthz` (process up) and `GET /readyz` (database reachable) on the API; the web container checks its own `/login`. The API image has no shell, so its container health check runs `/api healthcheck`.

## Back up and restore

Back up three things together: the database, the object storage bucket and the secrets. On a server set up with `deploy/deploy.sh`, `deploy/backup.sh` does all three. By hand:

```bash
docker compose exec -T postgres pg_dump -U postgres -Fc business_os > business_os-$(date +%F).dump
```

```bash
docker compose exec -T postgres pg_restore -U postgres -d business_os --clean --if-exists < business_os-YYYY-MM-DD.dump
```

Documents from a `deploy/backup.sh` backup:

```bash
docker compose exec -T storage tar -C /data -xf - < documents.tar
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

## Run the platform console

The console at `/admin` is where the service is run: memberships and payments, businesses and their access, people, and platform admins ([ADR 0015](../adr/0015-platform-console.md)). It shows account and billing details only, never a business's books. Members pay by EFT against an invoice ([ADR 0014](../adr/0014-membership-billing.md)): R99 a month or R1999 for lifetime access (`internal/billing`), after a 14-day trial.

1. **Bank details.** Set the `BILLING_*` variables above, at least the bank account and `BILLING_EMAIL`, and restart. Invoices already issued keep the details they were issued with. Until the bank account is set, the console overview warns and members are told the details are not set up yet.
2. **Platform admins.** The account must exist first (sign up in the app). Then, on the server:

   ```bash
   docker compose exec api /api grant-admin you@example.co.za
   ```

   `revoke-admin` takes it away and `list-admins` lists admins. Nothing in the web app can grant it.
3. **Two-step sign-in.** Opening `/admin` asks the admin to turn it on if it is off. A session from before it was on is refused until they sign out and in again with the code.
4. **Recording a payment.** When an EFT reflects, open the **Payments desk** (`/admin/billing`), find the invoice by the reference on the bank statement and choose **Record payment**. The amount must equal the invoice. The member's access is extended at once and they are emailed a receipt. A short or over-payment is settled outside the system.
5. **Chasing.** The overview lists invoices awaiting payment and businesses that need attention: read-only, without an active owner, or whose owner's trial or paid month ends within 7 days. To give someone more time, open the person and choose **More trial time**.
6. **Support requests.** From a person's page: unlock a sign-in after too many wrong passwords, sign someone out everywhere (lost phone), or reset two-step sign-in after confirming who is asking on a number you already have. From a business's page: give someone access, or change a person's role or access. Each action is in the console log; actions on a business also appear in that business's audit log, and account actions in the person's security events.

The API emails a reminder 3 days before a membership ends and a notice when it has ended, checked every hour. When no owner of a business is a member, the business is read-only for everyone in it: reads and exports work, changes answer `402 membership_required`, and its store syncs pause until the owner renews.

## Release controls

Privacy, financial intelligence and funding are released in stages ([ADR 0016](../adr/0016-privacy-and-consent.md), [0017](../adr/0017-funding-and-the-disclosure-gate.md), [0018](../adr/0018-financial-intelligence-engine.md)). Each stage is opened by a deliberate act, in this order. Nothing here needs a deploy except changing `FEATURES`.

| Stage | What opens it | Who signs off |
|---|---|---|
| Consent records, privacy settings, legal pages, financial profile | Live with the release. The seeded documents (version 1.0) are a framework and are marked not reviewed | |
| Final legal wording | In the console, **Data governance**: write a new version of each document (Terms, Privacy Policy, Data Processing Notice, Financial Intelligence and Funding Services Disclosure, Data Retention Policy), tick **Counsel has approved this wording**, publish. Mark a version material only if people must acknowledge it | Counsel (POPIA) |
| Funding Opportunities, coming soon (register interest) | Publish a counsel-reviewed Financial Intelligence and Funding Services Disclosure. Until then the page explains that registration opens soon and the API answers `503 pending_legal_review` | Counsel |
| Health score shown beyond the business | Review the model (weights, bands, minimum coverage) under **Data governance, Health score models**; save a new version with the reasons and activate it | Credit-risk methodology review |
| Opportunities listed to businesses | Verify providers (record the NCR or FSCA reference checked), publish opportunities, set `FEATURES=funding_marketplace` | Compliance (NCA, FAIS) |
| Sharing with a funder | Publish counsel-reviewed Third-Party Data Sharing Notice and Funding Application Authorisation; a second admin approves each provider for sharing; add `third_party_sharing` to `FEATURES` | Counsel and compliance |
| Sending packages to a funder's API | Register an integration for the provider in code, then add `provider_integrations` | Engineering and the provider |

To roll a stage back, remove the flag and restart; the API refuses the affected actions at once. Withdrawing a published document is done by publishing a corrected version.

**Funding interest desk.** Under **Funding** in the console: filter, open, and move interests through their statuses; the person who registered is told in the app and by email. Choosing **Awaiting information** needs a note saying what is needed. A business's financial summary is shown only while it allows review, and each reading is logged in the console log and the business's own audit log. **Export CSV** exports the current filter.

**Privacy requests and incidents.** Requests are due 30 days after receipt; overdue ones are flagged. Record what was done before completing or declining one. An incident involving personal information cannot be closed until the Information Regulator and the affected people have been notified and the dates recorded.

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
| The console says "Turn on two-step sign-in" | The platform admin has no authenticator set up. Choose Set up two-step sign-in on that screen |
| The console says "Sign in again with your code" | The session was opened before two-step sign-in was on, or with the password alone. Sign out and sign in with the code |
| `no account uses ...` from `grant-admin` | The person has not registered yet. They sign up in the web app first |
| A figure looks wrong | Click it. Every figure opens the ledger lines that produce it; compare with the [calculation reference](../reference/calculations.md) |

## Test

| Suite | Command | Needs |
|---|---|---|
| API unit and integration (ledger, tenancy, flows, contract) | `cd services/api && TEST_DATABASE_URL=postgres://postgres:...@localhost:5432/postgres go test -race ./...` | Postgres; each test creates and drops its own database |
| Web types and lint | `cd apps/web && npm run typecheck && npm run lint` | |
| Browser | `cd apps/web && E2E_BASE_URL=http://localhost:3000 npm run test:e2e` | The compose stack, seeded, with Mailpit on 8025 |
| Contract and docs drift | see `.github/workflows/ci.yml` | |
