# User journeys

Each journey names who does it, where, and what the platform guarantees along the way. The ones marked *tested* run in the browser suite (`apps/web/e2e`) on every change.

## 1. Start a business (owner) *tested*

1. Register with name, email and a password of at least 12 characters. 
2. Create the business: registered name, trading name, CIPC registration number, industry, financial year end (February by default), VAT status and number.
3. The business starts with a South African chart of accounts, standard VAT rates (15%, zero-rated, exempt, no VAT), default role grants and every figure at zero, each still explained.
4. Add a bank account and opening balances; opening balances balance automatically against opening-balance equity.

Guarantee: the new owner cannot see any other business, by link or by API (tested).

## 2. Keep the books up to date (bookkeeper, weekly)

1. Banking, Imports: upload the bank's CSV statement. Columns and date format are detected; duplicates already imported are skipped.
2. Banking, Reconcile: for each statement line, take the suggested match, settle an open invoice or bill, categorise it (the app remembers categories per counterparty), or record a transfer. *Matching is tested.*
3. Exclude lines that are not business transactions, with a reason.
4. The reconciliation status shows statement balance = ledger + unrecorded − unpresented, and any difference.

## 3. Bill a customer and get paid (finance)

1. Invoices, New: pick the customer, add lines with products, accounts, VAT rates and optional project, job or cost centre.
2. Issue it: the invoice is numbered and posts to receivables, revenue and VAT output.
3. When the money arrives, the statement line matches the invoice; part payments are allowed.
4. Aged receivables and the dashboard update immediately; overdue invoices raise an alert.

## 4. Capture a supplier bill and pay it (finance)

Expenses, New bill, or from a purchase order. Bills post to payables, the expense or asset account and VAT input. Payment is recorded from the bank line. Direct card spend without a bill is recorded as a transaction.

## 5. Buy through procurement (employee, procurement manager)

1. An employee raises a purchase request with lines and a reason.
2. A procurement manager approves or rejects it, captures supplier quotes and compares them side by side (price, lead time, terms), then accepts one.
3. The accepted quote becomes a purchase order. Orders at or above the approval threshold (Settings) wait for approval, and the person who raised an order or request cannot approve it while anyone else in the business can. A sole approver may approve their own, and that is recorded in the audit log.
4. Goods received are recorded against the order lines (part deliveries allowed).
5. The order is billed; the bill links back to the order and receipt.

## 6. Close the month (accountant)

1. Reconcile all bank accounts to month end.
2. Run depreciation for the month (safe to run more than once).
3. Review the trial balance and income statement; post adjusting journals with a reason.
4. Finances, Periods: close the month. Postings dated in a closed month are refused until it is reopened, and reopening is audited.
5. Reports: save the month's statements as a snapshot for the board or the bank.

## 7. Plan cash (owner, finance manager)

1. Forecasting: see the daily projected balance, the lowest point and every item behind it.
2. Scenarios: model a contract ending, a price increase, a customer paying late or a new hire, and compare with the base forecast.
3. Accuracy: past snapshots are compared with what the bank actually showed.

## 8. Prepare for a loan or investor (owner, accountant)

1. Financial Readiness: the score, what earned and lost points, and what to fix next, each linked to the place to fix it.
2. Fix the gaps (reconcile, close months, upload registration and tax documents, turn on two-factor sign-in).
3. Record today's score to track progress over time.
4. Funding pack: print or save as PDF the income statements, balance sheet, cash flow and ageing as at one date, with the readiness summary.

## 9. Bring in an accountant (owner) *tested*

1. Settings, Team: invite by email with a role (accountant, finance manager, procurement manager, employee, viewer, administrator).
2. The invitee receives an email link valid for 7 days, creates an account with that email or signs in, accepts and lands in the business with that role's permissions.
3. Settings, Roles: adjust what each role may do; changes apply on the member's next request.

## 10. Secure the account (every member)

Settings, Security: turn on two-factor sign-in by scanning a QR code with an authenticator app; change password; see every signed-in device and sign any of them out. Reusing an old refresh token signs that session out and records a security event.

## 11. Become a member (owner) *tested*

1. Every new account has a 14-day free trial with everything. Membership and billing (in the account menu, and under Settings) shows the days left, and a banner appears in the business in the last 5 days.
2. Pay for membership (R99 a month) or Buy lifetime access (R1999 once) issues an invoice. The page shows the amount, the bank details and the reference to use; the same arrives by email. The invoice opens as a printable document.
3. A platform administrator records the EFT once it reflects. The membership runs a month on from the end of the trial or the last paid month, or for life, and a receipt is emailed. Invoices and payments stay listed for the member's records.
4. If access ends, every business the person owns becomes read-only for the whole team until they pay: nothing is lost and everything can be viewed and exported.
