# 0014. A platform console for running the service

Status: accepted

## Context

Every screen so far belongs to one business. Running Mind your Business as a service needs a place outside any business: to see who has signed up, to match subscription payments made by EFT, to restore an owner's access, and to stop a business that does not pay. Making the operator a member of every business would have shown them every set of books, which nobody signed up for.

## Decision

- **Platform admins are a table, granted from the command line.** `platform_admins` lists the accounts that may use the console. The first one is granted with `api platform-admin grant <email>` inside the API container; after that, admins add and remove each other in the console. An admin cannot remove themselves, so there is always one left. The account must exist first.
- **The console needs two-step sign-in, on this session.** Sessions now record `second_factor`: true when the session was opened with the authenticator code, or when two-step sign-in was turned on in it. The console refuses a platform admin without two-step (`mfa_required`, and the console offers the setup inline) and a session opened before it was on (`second_factor_required`).
- **It sees accounts and billing, never the books.** Console transactions set `app.platform_admin`, which opens a narrow set of row-level security policies: read and update businesses, subscriptions and members, add members and invitations, write the business's audit log, and manage platform payments. Every other table (ledger, invoices, customers, documents, people, stores) has no such policy, so even a bug in console code cannot read it. A platform admin who is not a member of a business still gets 404 on that business's own routes.
- **Subscriptions are paid by EFT and recorded by hand.** Each business gets a payment reference (`MYB1001` onwards), shown with the bank account from `EFT_*` settings on Settings, Plan and billing. When the money arrives, an admin records it: the months start where the paid period ends (or when a running trial ends), the plan becomes active, and the owner is emailed a receipt. Payments are append-only.
- **Suspension closes a business without deleting anything.** A suspended business answers `business_suspended` to its members for everything except the business itself, its subscription and notifications, so they can still see why and how to pay. Reactivating restores access at once.
- **Everything is logged twice.** `platform_audit` (append-only) records every console and command-line action. Actions on a business are also written to that business's own audit log as `support.*`, so its owner sees what support changed.

## Consequences

- One small, separate area to run the service, with a short list of powers that are easy to review.
- Payments are matched by a person, not by a bank feed or card processor. That suits EFT, the common way small South African businesses pay, and keeps card data out of scope; a payment provider can be added later as another payment method.
- Status changes are manual: an account whose trial ended or whose paid period passed shows under "Needs attention", and an admin decides whether to chase it, mark it overdue or suspend it. Nothing is suspended automatically.
- Resetting someone's two-step sign-in is possible from the console, which makes support calls a social-engineering target. The console asks the admin to confirm identity first, and the reset is logged and shown in the person's security events.
- Existing sessions are not second-factor sessions; a platform admin signs in again with their code after the upgrade.
