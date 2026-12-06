# 0014. Membership billing: one price, paid by EFT, read-only when it lapses

Status: accepted

## Context

The platform is monetised by membership: a 14-day free trial, then R99 a month, or R1999 once for lifetime access. There are no tiers; a member has everything. Members pay by EFT for now, and a card gateway will follow. Every account needs a billing section to follow its payments and invoices and to renew with one button. The schema had a per-business `subscriptions` placeholder with four plans that nothing enforced.

## Decision

- **A membership belongs to a person's account, not to a business.** Every account starts a 14-day trial when it is created (migration 00007 gave existing accounts the same 14 days from the release). One membership covers every business the person owns.
- **A business has full access while any of its active owners is a member.** The people an owner invites work under the owner's membership and never need their own. `business_has_access()` in Postgres is the rule; the API, the web app and the store sync all ask it.
- **A lapsed business is read-only, not locked.** Reads, reports, prints and exports keep working, so an owner never loses sight of their books. Every change in a business answers `402 membership_required`, except marking one's own notifications read. Store syncs and custom-store pushes pause. A person whose own membership has ended cannot add a business. The API tells the web app `access: read_only` and offers only view permissions, so the interface hides what would be refused and shows a banner saying why.
- **Pay for membership issues an invoice.** It is numbered `MYB000123`, and the number is the EFT reference. Pressing the button again returns the invoice already waiting. Choosing the other option (monthly or lifetime) cancels that one and issues a new one, so there is only one invoice to pay. The invoice keeps its price, VAT, seller and bank details as they were when it was issued.
- **A platform administrator records the EFT** once it reflects. The amount must equal the invoice. The membership is then extended by one month from the later of now and the end of what is already covered (trial included), or made lifetime. Payments are immutable rows. A cancelled invoice can still be paid, because the money arrived. Administrators are marked with `api grant-admin EMAIL`; nothing in the web app can grant it.
- **The server's configuration is the seller.** `BILLING_*` variables give the name, address, registration and VAT numbers, bank account and the address for proof of payment. With a VAT number set, invoices are tax invoices with 15% VAT included in the price. Bank details that are not configured are shown as not set up, never invented.
- **Email at each step:** the invoice with EFT instructions (and a notice to `BILLING_EMAIL`), a receipt when the payment is recorded, a reminder 3 days before access ends and a notice when it has ended. Reminders go only to people who own a business, once per period, claimed in the database so two API instances never both send.

## Consequences

- Confirming payments is manual until a gateway exists. A gateway will record payments through the same path (`membership_payments.method` gains a value) and nothing else changes.
- Part payments are not recorded. A short or over-payment is settled outside the system, or the invoice is cancelled and a new one issued.
- Billing tables are global, like `users`, and are read by user id in code rather than by row-level security. The tests check that one person cannot see another's invoices.
- An owner who lets the membership lapse leaves their team read-only too. That is deliberate: the banner tells the team to ask the owner to renew.
