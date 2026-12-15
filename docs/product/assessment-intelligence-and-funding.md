# Assessment: privacy, financial intelligence and funding

This assessment covers the specification "Product Enhancement, Data Governance, Financial Intelligence and Funding Marketplace". It compares that specification with the platform as it stood, records what was reused, what was built and what was deliberately held back, and lists the decisions that need specialist review before activation. The decisions themselves are recorded in ADRs [0016](../adr/0016-privacy-and-consent.md), [0017](../adr/0017-funding-and-the-disclosure-gate.md) and [0018](../adr/0018-financial-intelligence-engine.md). How to open each stage is in the runbook under [release controls](../operations/runbook.md#release-controls).

## The platform before this work

| Area | What existed | Fit for the specification |
|---|---|---|
| Users and sign-in | One identity per person, sessions, two-step sign-in, per-IP limits on authentication | Reused. Registration gained the acknowledgements; nothing about accounts was duplicated |
| Tenancy | Shared schema with Postgres row-level security forced on every tenant table; the run-time role cannot bypass it | Reused for every new tenant table. Console access uses the existing narrow `app.platform_admin` policies |
| Permissions | Role grants per business, checked per request, documented from the code | Extended with `intelligence.view`, `intelligence.manage`, `funding.view` and `funding.manage` |
| Accounting | Double-entry ledger as the only source of figures; statements, ageing, cash flow, forecast and readiness built on it | Reused as the engine's only input. No figure is stored twice or entered separately for funding |
| Readiness | Evidence-based readiness score and funding pack | Reused inside funding readiness |
| Audit | Business audit log and the append-only platform audit | Reused for every new action; console readings of a business's summary are written to both |
| Console | Platform console behind two-step sign-in, accounts and billing only | Extended with Funding and Data governance; still never reads the books |
| Email and notifications | SMTP behind an interface, in-app notifications | Reused. Subjects never carry financial figures |
| Legal and consent | Static terms link; no record of what anyone accepted | Gap: built (ADR 0016) |
| Feature control | None | Gap: `FEATURES` setting, off by default, validated at start-up |

## What was built, by section

| Specification area | Status | Notes |
|---|---|---|
| Versioned legal documents and acceptance records | Built | Seven document types, draft and publish, counsel-review flag, material updates with notices and server-side enforcement |
| Registration consents | Built | Three unticked required boxes and a separate unticked marketing choice, recorded against the versions shown |
| Policy updates for existing customers | Built | Banner, email notice, acknowledgement dialog; dependent processing refused until acknowledged |
| Consent management | Built | Purposes with lawful bases, append-only permission records, withdrawal hooks, Settings, Privacy and data |
| Data sharing authorisations and disclosure logs | Built, held back | Behind `third_party_sharing` and a reviewed authorisation notice |
| Ten-step disclosure gate | Built | On the server, in one locked transaction; refusals logged with a reason |
| Financial Intelligence Engine | Built | Metrics with period, source, method, assumptions, completeness, verification and timestamp; health score with configurable weights and bands; readiness; stored assessments; the specified endpoints |
| Funding Opportunities, coming soon | Built, held back | Interest form opens when a reviewed disclosure is published. Nothing is sent to any funder |
| Console funding management | Built | Overview, filters, CSV export, status updates with notifications, providers with regulatory verification, two-person sharing approval, opportunities that cannot be published for an unverified provider |
| Integration layer | Partly built | Provider-independent interface and a versioned package (`myb.financial-package/1`) with no zero-filling. Mode A (document) works; mode B needs a provider integration, none ships; mode C (embedded) is not built |
| Console data governance | Built | Documents, purposes, retention schedule, requests, incidents, score models, consent evidence lookup |
| Security | Built | Tenant isolation by row-level security on every new table, permission checks, append-only triggers, audit of every action and every reading |
| Notifications | Built | In-app and email for interest status; no figures in subjects |
| Analytics | Partly built | Console counts by status, type, purpose and industry, and totals requested. No cross-business analysis of financial records, and no product event tracking |
| Feature flags | Built | `funding_marketplace`, `third_party_sharing`, `provider_integrations`; all off |
| Tests | Built | API tests for consent records, policy updates, privacy requests, funding interest, the marketplace guards, every gate refusal, tenant isolation, score models and agreement with the reports; browser tests for registration, privacy settings, the coming-soon page and the console funding desk |
| Documentation | Built | This assessment, three ADRs, calculation reference, runbook release controls, regenerated ERD, permissions and OpenAPI |
| Mobile and desktop UI | Built | Responsive layouts in the existing design system |

## Deliberate departures

- **Interest opens on legal review, not on deploy.** The specification launches the coming-soon page with the interest form. The form stays closed until counsel-approved disclosure wording is published, following the instruction to launch after legal review.
- **The funding team sees a summary only with permission.** Registering interest does not give the platform's staff access to a business's figures. A separate, optional permission stores a summary at that moment (no monthly figures); withdrawing it deletes the summary, and each reading is logged where the business can see it.
- **Borrowings means long-term liabilities only.** Counting every liability as debt would treat accruals, VAT and PAYE as loans. Debt metrics use accounts marked as long-term liabilities; the method text says so.
- **No verification level is overstated.** `bank_connected` and `independently_verified` exist in the model and are never assigned, and company registration is described as on file, never as verified.
- **The disclosure log stores a fingerprint, not the package.** Keeping copies of shared financial data would create a second store to protect; the SHA-256 proves what was sent.
- **No cross-business analytics on the books.** Aggregating businesses' financial records for platform analytics would need its own purpose, basis and notice. Not built.
- **Computed on request.** Intelligence is calculated when asked and stored only when an assessment is recorded.

## Needs specialist review before activation

| Item | Reviewer | Blocks |
|---|---|---|
| All seven legal documents (the seeded wording is a framework) | Counsel, POPIA | Publishing reviewed versions; the interest form; sharing |
| Purposes and lawful bases, especially legitimate interest for product analytics and funding review as consent | Counsel, POPIA | Changes to purpose configuration |
| Retention periods | Counsel, with tax and companies law | The schedule shown to customers |
| Health score weights, bands and minimum coverage (model 1 is a hypothesis from the specification) | Credit-risk methodology | Showing the score outside the business |
| Whether listing opportunities, collecting interest for funders or sharing packages is credit intermediation or advice | NCA and FAIS compliance | `funding_marketplace`, `third_party_sharing` |
| Provider verification procedure (which registers are checked, how often) | Compliance | Publishing opportunities |
| Breach notification procedure | Counsel, Information Officer | Incident handling |

## Risks and follow-ups

- **Retention is documented, not enforced.** Nothing deletes data when its period ends. See the backlog.
- **Access and deletion requests are handled by hand.** The request desk tracks them; there is no automated export or erasure yet.
- **The engine recomputes per request.** Fine at current volumes; large books may need snapshots.
- **Notices to all users on a material update** are sent by a background job a minute at a time; a large user base will take time to reach, and processing waits for each person's acknowledgement in the meantime.
