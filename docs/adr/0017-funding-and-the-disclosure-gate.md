# 0017. Funding interest first, sharing behind a gate and feature flags

Status: accepted

## Context

The plan is a funding marketplace: businesses register interest, the platform identifies suitable funders, and, with the business's authorisation, shares a defined package of its financial information with a funder. Sharing financial records with a third party is the most sensitive thing the platform could do. Arranging credit touches the National Credit Act, and advising on financial products touches FAIS. Neither the legal wording nor the regulated workflows have had specialist review yet. The first release must be useful without any of that risk.

## Decision

- **Release in stages, each behind a control.** Registering interest opens only when the current Financial Intelligence and Funding Services Disclosure is a counsel-reviewed version (`pending_legal_review` until then). Showing opportunities needs `FEATURES=funding_marketplace`. Authorising and performing sharing needs `FEATURES=third_party_sharing` and a counsel-reviewed Funding Application Authorisation. Sending packages to a funder's API needs `provider_integrations`, which cannot be on without `third_party_sharing`. All flags are off by default.
- **Interest is not an application, and nothing leaves the platform.** The interest form records the amount, type, purpose, timeframe and contact details with the funding_interest permission (required). Two optional choices sit beside it: funding review, which lets the platform's funding team read a summary of the business's financial health taken at that moment, and funding updates by email. The summary has no monthly figures. Each reading by the team is written to the platform audit and the business's own audit log. Withdrawing review deletes the summary.
- **The funding team works from the console**, with filters, a CSV export guarded against formula injection, and status changes that notify the person who registered (in the app and by email, with no figures in the subject). The console never reads the books; it reads only the consented summary.
- **Providers are verified before anything depends on them.** A provider is verified by recording the regulatory status and reference that were checked (for example NCR registration or an FSP licence), with the admin's name. Opportunities can be published only for a verified, active provider (a database trigger enforces it); a provider that loses verification takes its opportunities down and its sharing approval with it. Approving a provider to receive shared data needs a second administrator (`same_approver`).
- **Every disclosure passes one gate on the server.** An authorisation names one recipient, the data categories, the purpose (funding assessment) and an expiry of at most 90 days, against the notice version shown. Disclosing runs ten checks in order inside the transaction that records the transfer, with the authorisation and the recipient locked: the feature is on; the person holds funding.manage; the authorisation belongs to this business; it is not withdrawn; it has not expired; the third-party disclosure permission is granted; the notice is still the version in force and reviewed; the recipient is verified, active and approved; every category is authorised; the purpose matches and a transfer method exists. A refusal is logged with its reason in a separate transaction.
- **The package is versioned and honest.** `myb.financial-package/1` contains only the authorised sections. Missing data is absent or null with a note, never zero. Registration is never presented as independently verified. The disclosure log stores the package's SHA-256, the categories, the recipient, the method and the outcome, not the package.
- **Integration is provider-independent.** Mode A (document sharing) returns the sealed package to the business to send. Mode B (API) calls a registered `Integration` for the provider; none ships. Mode C (embedded application) is not built.

## Consequences

- The coming-soon page and the interest desk can go live as soon as counsel approves the disclosure, without exposing any sharing.
- Turning on sharing is a deliberate, reviewable act: wording approved, a provider verified and approved by two people, the flag set.
- The platform does not decide on credit or recommend products. Whether any later stage needs NCR registration or a FAIS licence is for specialist advice before it is switched on.
