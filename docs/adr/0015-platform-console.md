# 0015. A platform console for running the service

Status: accepted

## Context

Every screen so far belongs to one business. Running Mind your Business as a service needs a place outside any business: to see who has signed up and whose membership is running out, to match EFT payments to membership invoices (ADR 0014), and to help people who are locked out or need more time. Making the operator a member of every business would have shown them every set of books, which nobody signed up for.

## Decision

- **Platform admins are marked from the server only.** `users.platform_admin` (from ADR 0014) decides who may use the console. It is set with `api grant-admin EMAIL` inside the API container and removed with `api revoke-admin EMAIL`; `api list-admins` lists them. The console lists admins but cannot add or remove them, so a stolen console sign-in cannot create more. The account must exist first.
- **The console needs two-step sign-in, on this session.** Sessions now record `second_factor`: true when the session was opened with the authenticator code, or when two-step sign-in was turned on in it. The console refuses a platform admin without two-step (`mfa_required`, and the console offers the setup inline) and a session opened before it was on (`second_factor_required`). The payments desk from ADR 0014 moves behind the same gate, under `/api/v1/admin/billing`.
- **It sees accounts and billing, never the books.** Console transactions set `app.platform_admin`, which opens a narrow set of row-level security policies: read businesses, read and change members, add invitations, and write the business's audit log. Memberships, membership invoices and users are global tables. Every other tenant table (ledger, invoices, customers, documents, people, stores) has no such policy, so even a bug in console code cannot read it. A platform admin who is not a member of a business still gets 404 on that business's own routes.
- **Businesses are shown by the membership their access follows.** A business has full access while any active owner is a member, so the console shows the owner whose membership lasts longest, the access that gives (full or read-only) and until when. "Needs attention" lists businesses that are read-only, have no active owner, or whose owner's trial or paid month ends within 7 days.
- **Support actions are few and logged.** From a person's page: more trial time (the trial ends at the end of a chosen day, at most a year away; not for lifetime members), unlock sign-in, sign out everywhere, reset two-step sign-in. From a business's page: give someone access (an existing account is added, anyone else is invited), change a person's role or access, never leaving a business without an active owner. An admin cannot use these on their own account.
- **Everything is logged twice.** `platform_audit` (append-only) records every console and command-line action, payments recorded and invoices cancelled included. Actions on a business are also written to that business's own audit log as `support.*`, so its owner sees what support changed.

## Consequences

- One small, separate area to run the service, with a short list of powers that are easy to review.
- Revenue figures follow memberships: monthly renewals are monthly members times the monthly price, and collections are the payments recorded. Lifetime sales show in collections in the month they are paid.
- Resetting someone's two-step sign-in is possible from the console, which makes support calls a social-engineering target. The console asks the admin to confirm identity first, and the reset is logged and shown in the person's security events.
- Existing sessions are not second-factor sessions; a platform admin signs in again with their code after the upgrade, and the payments desk needs two-step sign-in from now on.
