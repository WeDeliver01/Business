# Backlog

What is not built yet, in priority order, with the reason it matters. Items move to done when merged with tests.

## Now: before the first paying customer

| # | Item | Why |
|---|---|---|
| 1 | Unify the runway definition | The dashboard divides cash by total net bank movement (a loan received counts as inflow); the readiness check excludes financing. Use the readiness definition on the dashboard and say so in the hint |
| 2 | Invoice PDF and email to the customer | Owners must be able to send what they issue. Render from the same totals, attach to an email, record that it was sent |
| 3 | Data export | A business must be able to take its records with it (POPIA access requests and plain good practice): journal, documents and contacts as CSV, plus uploaded files |
| 4 | Encryption key rotation | `APP_ENCRYPTION_KEY` protects two-factor seeds; rotating it today makes existing seeds unreadable. Add key versions and re-encrypt on rotation |
| 5 | Card payments for membership | Membership is paid by EFT and confirmed by hand ([ADR 0014](../adr/0014-membership-billing.md)). Connect a payment gateway so payments are recorded the moment they clear, through the same payment path |
| 6 | Pin CI actions by commit and sign images | Supply-chain hardening: pin each action to a commit, produce an SBOM and sign the images on release |

## Next

| # | Item | Why |
|---|---|---|
| 7 | Budgets against actuals | The schema has budgets and budget lines; add the API, entry screens and a budget column in the income statement |
| 8 | OFX and other statement formats; bank feeds | CSV covers every South African bank's export, but feeds remove the weekly upload |
| 9 | Credit notes and supplier credits as documents | Today corrections are voids and re-issues; a credit note is the expected document |
| 10 | Period balances for large ledgers | Reports read journal lines directly; past a few million lines per business, keep closed-period balances and read only the open months |
| 11 | Tracing and metrics | Structured logs with request ids exist; add OpenTelemetry traces and RED metrics per route |
| 12 | Operator console | An audited, separate role for support staff to see a business with the owner's consent |

## Business management, after Cycle 1

See the [Cycle 1 gap matrix](cycle1-gap-matrix.md) for what is built.

| # | Item | Why |
|---|---|---|
| 17 | Sales quotes | Acceptance scenario 24 expects an invoice issued from an accepted quote; leads stop at a quote document today |
| 18 | Expense claims with approval | The approvals inbox covers purchasing and leave; staff spend needs its own record before it can be approved and posted |
| 19 | South African public holidays in leave | Leave days skip weekends only, so a request over a public holiday counts one day too many |
| 20 | Recurring checklists | Templates run when started; opening and closing routines should start themselves on a schedule |
| 21 | Time capture on tasks | Needed before labour cost can reach project profitability |
| 22 | Stock valuation | Stock is quantities only by decision; valuing it needs a costing method and postings, which is a ledger change |
| 23 | Recurring income | Income entered by hand on the Money page is one entry at a time; retainers and rent received should repeat on a schedule |
| 24 | Investment holdings | An investment account holds one value; units, prices and separate dividend income are not tracked |

## Online stores

| # | Item | Why |
|---|---|---|
| 25 | Webhooks from WooCommerce and Shopify | Stores are read every 15 minutes; webhooks would make orders appear at once and cut the number of reads |
| 26 | Payout and fee matching | Orders are recorded at what the buyer paid. Shopify Payments, PayFast and Yoco pay out less their fees on a later day; importing payouts would record fees and match deposits on the bank statement |
| 27 | WooCommerce variations and Shopify orders over 30 lines | Variation products are listed under their parent only, and a Shopify order's lines past the first 30 are not read |
| 28 | Stock back on refunds and returns | Refunds do not return stock, because a refund does not say whether goods came back; a return record would |
| 29 | Rand totals for foreign-currency orders | Orders in other currencies are shown but not recorded or counted; needs exchange rates (see Multi-currency) |
| 30 | Changing a store's start date | The date orders are read from is fixed at connect; moving it back needs a full re-read and care with what is already recorded |

## Later

| # | Item | Why |
|---|---|---|
| 13 | Multi-currency | Foreign customers and suppliers, with realised and unrealised exchange differences |
| 14 | Payroll journal import | Post payroll from the payroll provider's export instead of a manual journal |
| 15 | Dark theme | The token set has room for it; light only today by decision |
| 16 | Mobile capture | Photograph a receipt and attach it to a bank line |

## Membership billing

| # | Item | Why |
|---|---|---|
| 30 | Import bank statements to match EFTs | Today an administrator records each EFT by hand; matching a statement by reference would confirm most payments in one step |
| 31 | Part payments and refunds | Only full payments are recorded; short payments and refunds are settled outside the system |
| 32 | Hand a business to a new owner | Access follows the owners' memberships, so moving ownership should say what happens to access |

## Privacy, financial intelligence and funding

See the [assessment](assessment-intelligence-and-funding.md) for what is held back and why.

| # | Item | Why |
|---|---|---|
| 40 | Counsel-approved legal wording | The seeded documents are a framework; the interest form, sharing and the marketplace stay closed until reviewed versions are published |
| 41 | Enforce the retention schedule | Periods are recorded and shown but nothing deletes or anonymises data when a period ends |
| 42 | Self-service access and deletion | Requests are tracked and answered by hand; an export of a person's data and an erasure workflow would meet the 30 days reliably (with backlog item 3) |
| 43 | Methodology review of the health score | Model 1's weights and bands are a starting hypothesis; review, then activate a model with the reasons recorded |
| 44 | Provider integrations (mode B) and embedded applications (mode C) | Only document sharing works; each funder's API needs its own `Integration`, after a data processing agreement |
| 45 | Bank feeds | Would allow the `bank_connected` verification level and fresher figures |
| 46 | Explanations written by AI over the engine's figures | Plain-language commentary on the deterministic metrics, never producing them |
| 47 | Product analytics with its own notice | Usage measurement needs a purpose, a basis and an opt-out before it is collected |
| 48 | Snapshots for large books | The engine computes on request; cache per business and as-of date if it gets slow |

## Done in this release

Ledger with posting rules enforced by the database; tenancy by row-level security with a direct database test; invoicing, bills, payments and transactions; CSV statement import and reconciliation with suggestions; operations costing and depreciation; procurement from request to bill; deterministic forecasting with scenarios and accuracy; statements, VAT, ageing, profitability, break-even and snapshots; readiness with history and funding pack; roles and permissions; two-factor sign-in, sessions and audit log; SMTP email; containers, compose stack, CI with contract and documentation drift checks; browser tests for figures, reconciliation, onboarding, isolation and invitations. Privacy and consent records with versioned legal documents, the financial intelligence engine and profile, coming-soon funding with the console funding desk and data governance, and the disclosure gate behind feature flags.
