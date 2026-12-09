# 0016. Versioned legal documents and an append-only record of permissions

Status: accepted

## Context

The product is moving towards financial intelligence and, later, helping businesses find funding. Both use a business's financial records for purposes beyond keeping its books. POPIA asks for a lawful basis for each purpose, for consent that is specific, informed and voluntary where consent is the basis, and for proof of what a person agreed to and when. Before this change there was no record of which terms anyone had accepted, and nothing tied a use of data to a permission.

## Decision

- **Legal documents are versioned rows, not pages.** `legal_documents` holds each version of the Terms, the Privacy Policy, the Data Processing Notice, the Financial Intelligence and Funding Services Disclosure, the Third-Party Data Sharing Notice, the Funding Application Authorisation and the Data Retention Policy. A version is a draft until published; published wording never changes (`not_draft`). Publishing needs `legal_reviewed`, which an administrator sets to record that counsel approved the wording. Publishing retires the previous version. The seeded 1.0 versions are published but marked not reviewed: they are the framework, and the features that depend on review stay closed until reviewed versions are published.
- **Purposes carry their lawful basis.** `processing_purposes` names each use (terms acceptance, privacy acknowledgement, the future-services disclosure, product email, funding interest, funding review, third-party disclosure, and so on) with its basis: consent, contract, legal obligation, legitimate interest or acknowledgement. Consent purposes are always optional. Acknowledgements name the document they acknowledge.
- **Permissions are an append-only event log.** `permission_records` gets one row per decision: granted, declined, withdrawn, expired or superseded, with the document version, how it was collected (registration, privacy settings, policy update, funding form and so on), who decided, and the IP address and user agent. A trigger refuses updates and deletes for every role. The current state of a purpose is its latest record. Nothing is ever edited, so the history is the evidence.
- **Registration records the acknowledgements against the versions shown.** The form has three unticked boxes (terms, privacy, future services) and a separate, unticked marketing choice. Declining marketing never limits the account. The API refuses a registration whose document IDs are not the current versions.
- **A material update waits for acknowledgement.** Publishing a material version queues a notice to every user (email and a banner). Until a person acknowledges it, processing that depends on the document is refused on the server (`acknowledgement_required`), not only hidden in the UI. A non-material version needs no acknowledgement.
- **Permissions that need context are given where they are used.** Funding interest, funding review and third-party disclosure can be withdrawn from Settings but only granted on the funding page, where the person sees what they are agreeing to (`given_where_used`). Withdrawal runs hooks: withdrawing funding review deletes the stored summaries; withdrawing funding interest withdraws open interests; withdrawing third-party disclosure withdraws active authorisations.
- **Requests and incidents have a home.** `privacy_requests` (access, correction, objection, deletion, withdrawal, complaint) are due 30 days after receipt, and closing one needs a note of what was done. `security_incidents` cannot be closed while personal information was involved and the Information Regulator or the affected people have not been notified (POPIA section 22).
- **People see and change all of it themselves** under Settings, Privacy and data: purposes with their basis and state, their decision history, data categories, requests and the retention schedule.

## Consequences

- Any permission can be proved: who, when, against which wording, from where.
- The record grows forever. It is small per person, and its integrity matters more than its size.
- Legal wording lives in the database, so changing it is an operational task (draft, counsel, publish) rather than a deploy. The seeded wording is a draft framework and must be replaced by counsel-approved text before the features that depend on it are opened.
- Retention periods are recorded and shown; deleting data when a period ends is not automated yet (backlog).
