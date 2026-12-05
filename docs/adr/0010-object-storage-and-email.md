# 0010. S3-compatible storage and SMTP email behind small interfaces

Status: accepted

## Context

Uploaded documents (statements, receipts, registration papers) must survive container replacement, and invitations and password resets must reach people. Self-hosters and cloud deployments need different providers.

## Decision

- Documents go through a two-method `Storage` interface with a local-disk driver (development) and an S3 driver (minio-go, any S3-compatible service). The API creates its bucket on first start. Object keys are `business_id/document_id.ext`; downloads are streamed through the API after a permission check, never by public URL.
- The reference compose stack runs VersityGW as its S3 service. MinIO's community images are no longer published on Docker Hub; VersityGW is Apache-2.0, single-binary and stores objects as plain files.
- Email goes through a one-method `Mailer` interface: an SMTP driver for any relay (implicit TLS on 465, STARTTLS otherwise, credentials only over TLS) and a log driver that records recipient and subject only, never the body, so tokens do not reach logs. The compose stack delivers to Mailpit, visible at `http://localhost:8025`.

## Consequences

- Switching to AWS S3, Cloudflare R2 or a provider's SMTP relay is configuration, not code.
- Without `SMTP_HOST`, a production API logs a warning at start-up: invitations and resets are not delivered.
