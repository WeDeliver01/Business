# Calculation reference

How every figure in Mind your Business is produced. All figures are computed when requested from posted journal lines and open documents ([ADR 0003](../adr/0003-ledger-source-of-truth.md)); none is stored. Amounts are integer cents and rates are basis points ([ADR 0004](../adr/0004-money-representation.md)). Each section names the code that implements it, which is the authority if this page and the code ever differ.

Conventions used below:

- *Natural balance*: debit minus credit for assets and expenses; credit minus debit for liabilities, equity and revenue.
- *Bank accounts*: ledger accounts with subtype `bank` (current, savings and cash on hand). Transfers between two bank accounts net to zero in every cash figure. Investment accounts are assets with subtype `current_asset` and cash-flow category `investing`, so they are never cash in bank; money moved into one is an investing outflow.
- *Financial year*: starts the month after the business's year-end month (February by default, so 1 March).

## Ledger rules

`internal/ledger`, `migrations/00001_foundation.sql`

| Rule | Enforcement |
|---|---|
| Every entry balances: total debits equal total credits, and there are at least two lines | Database trigger; the entry is rejected |
| A line is a debit or a credit, never both, never negative | Check constraint |
| Postings dated in a closed month are refused | Database trigger on `accounting_periods` |
| Posted entries are never edited or deleted | Corrections post a reversal; documents are voided, which posts their reversal |
| Reversal is allowed for manual, opening-balance and depreciation entries | Ledger service; document entries are reversed by voiding the document |
| Receivables and payables control accounts take postings only from invoices, bills and payments | Ledger service (`TestControlAccountsNeedDocuments`) |
| Opening balances are balanced automatically against the opening-balance equity account | Ledger service |
| Imported bank statement lines are immutable | Database trigger |

## Documents

`internal/invoicing`, `internal/expenses`, `internal/payments`, `internal/platform/money`

- **Line amount** = quantity × unit price, rounded half away from zero to the cent once per line.
- **Line VAT** = line amount × rate, rounded per line. Zero-rated, exempt and no-VAT lines carry no VAT but are tagged with their rate so the VAT return can report them.
- **Document total** = sum of line amounts + sum of line VAT.
- **Outstanding** = total − amount paid. Payments are allocated to documents; one payment can settle several.
- **Overdue** = outstanding > 0 and due date before today.

## Dashboard

`internal/reports/dashboard.go`. Metrics the member's role may not see are left out, not shown as zero.

| Figure | Definition | Opens |
|---|---|---|
| Cash in bank | Sum of debit − credit on bank accounts for entries dated up to today | Bank ledger to today |
| Average monthly net outflow | Mean of (cash out − cash in) on bank accounts over the last three full months, transfers excluded. Negative means cash grew | Cash flow for those months |
| Cash runway | Cash in bank ÷ average monthly net outflow, in tenths of a month. Shown only when there is an outflow | Cash flow |
| Revenue this month | Natural balance of revenue accounts from the 1st to today. Compared with the same days of last month | Revenue ledger lines |
| Gross margin this month | Gross profit ÷ revenue | Income statement, month to date |
| Net profit this month / financial year | Net profit from the income statement for the period | Income statement |
| Owed to you | Sum of outstanding on issued and part-paid invoices | Aged receivables |
| Overdue from customers | Outstanding on those invoices whose due date has passed | Overdue invoices |
| You owe suppliers | Sum of outstanding on posted and part-paid bills | Aged payables |
| Bills due in 7 days | Outstanding on bills due from today to today + 7 | Those bills |
| VAT owed (refund if negative) | Credit − debit on the VAT output and VAT input accounts to today. Payments to SARS reduce it | VAT ledger |
| Bank lines to reconcile | Count of statement lines with status unreconciled | Those lines |

Alerts: runway under three months, cash in bank below the low-cash threshold set in Settings, overdue invoices, bills past their due date, bills due this week, bank lines older than 30 days not reconciled, a loss-making month so far, and earlier months not yet closed. Each alert opens the records behind it.

## Income statement

`ProfitAndLossFor` in `internal/reports/statements.go`

```
Revenue                      natural balance of revenue accounts
- Cost of sales              natural balance of cost-of-sales expense accounts
= Gross profit               gross margin = gross profit / revenue
- Operating expenses         all other expense accounts except finance costs, depreciation is included here
= Operating profit           EBITDA = operating profit + depreciation
+ Other income               revenue accounts with subtype other_income
- Finance and other costs
= Profit before tax
- Income tax
= Net profit                 net margin = net profit / revenue
```

Margins are omitted, not shown as zero, when revenue is zero. **Comparison**: the previous period of the same length, or the same dates a year earlier. Any dimension filter (customer, project, job, cost centre) narrows every line, so a filtered statement still adds up.

## Balance sheet

`BalanceSheetFor`. Balances to the date, by account subtype: current assets, non-current assets, current liabilities, non-current liabilities, and equity. **Current year earnings** is net profit from the start of the financial year to the date; **retained earnings** includes all earlier years' profit. The statement checks that assets = liabilities + equity and shows the difference if any; posting rules make it zero.

## Cash flow (direct method)

`CashFlowFor`. Every entry that moves a bank account is split by its other lines: each counterpart line's credit − debit is the cash it brought in. Because entries balance, the counterparts sum exactly to the bank movement, and transfers between banks net to zero. Each counterpart account's cash-flow category (operating, investing or financing) places it in a section. The report shows opening cash + net change = closing cash and confirms that closing cash equals the bank ledger.

## Trial balance

`TrialBalanceFor`. Each account's debits and credits in the range, and the closing balance. Totals of debit and credit balances must be equal; the report states whether they are.

## VAT return

`VATFor` in `internal/reports/analysis.go`. Lines are grouped by tax rate. A taxed line belongs to the output side when its entry carries VAT output (or, for zero-rated and exempt lines with no VAT line, when it is revenue); otherwise it is input. For each rate: net amount and VAT. **VAT payable** = output VAT − input VAT. The ledger movement on the two VAT accounts is shown beside it, so a manual posting to a VAT account without a rate shows as a difference to investigate.

**Registration threshold** (`readiness.VATThresholdCents`): R1 million of taxable supplies in 12 months until 31 March 2026, R2.3 million from 1 April 2026 (SARS, [registration threshold](https://www.sars.gov.za/faq/what-is-the-new-threshold-for-vat-registration/)).

## Ageing

`AgeingAsOf`. Rebuilds what was outstanding at a date: documents issued by then and not voided by then, less payments dated by then that were not reversed by then. Days overdue = date − due date. Buckets: current (not yet due), 1 to 30, 31 to 60, 61 to 90, over 90. The total is shown beside the receivables or payables control-account balance so any difference is visible.

## Profitability by dimension

`ProfitabilityFor`. Revenue and costs are split by a dimension tag on journal lines: customer, project, job or cost centre. Lines without the tag are reported as **unallocated**, so the rows always add up to the income statement. For products, revenue comes from invoice lines and cost from each product's standard cost price × quantity.

## Break-even

`BreakEvenFor`. Expense accounts are classified by cost behaviour: cost of sales is variable unless set otherwise; an account with no behaviour set counts as fixed and is listed as unclassified so it can be reviewed. Income tax is excluded.

```
Contribution             = revenue - variable costs
Contribution margin      = contribution / revenue
Break-even revenue       = fixed costs / contribution margin      (not reachable if margin <= 0)
Monthly figures          = period figure x 30.4375 / days in period
Margin of safety         = (revenue - break-even revenue) / revenue
```

## Money page

`internal/cashbook`. The page where balances, income and movements are entered by hand, for a business with no statements to import.

| Figure | Definition |
|---|---|
| Account balance | Natural balance of the account's ledger account to today. Credit cards are shown as the amount owed (credit − debit) |
| Available cash | Sum of current and cash-on-hand accounts |
| Savings | Sum of savings accounts. Savings are also part of cash in bank on the dashboard |
| Investments | Sum of investment accounts. Not part of cash in bank, runway or the cash flow statement's cash line |
| Owed on cards | Sum of credit card balances owed |
| Net position | Available cash + savings + investments − owed on cards |
| Received this month / financial year | Posted income transactions plus customer payments received, by the date the money came in, VAT included |
| Earned this month / financial year | Natural balance of revenue and other income accounts for the period, VAT excluded. Includes interest and investment gains recorded by balance updates |
| Income by source | Earned, per revenue or other income account. An income source is a revenue account (4100 to 4499) or, for other income, 4700 to 4999 |

**Entries.** Recording income posts a normal income transaction (bank debit, income source credit, VAT output where the amount includes VAT). Moving money debits the receiving account and credits the paying one, source `transfer`. A balance update posts only the difference between the entered balance and the books on that date, source `balance_update`, against:

| Reason | Counter account | Allowed on |
|---|---|---|
| Interest earned | Interest received (46xx), created if missing | Current, savings and cash; increases only |
| Growth or loss in value | Investment gains and losses (465x to 469x), created if missing | Investments |
| Fees charged | Bank charges | All; must lower the balance (raise it for cards) |
| Correcting the balance | Opening balance equity | All |

An update that matches the books is refused, so no empty entry is posted.

## Online stores

`internal/stores`. Orders read from WooCommerce or Shopify, or pushed by a custom store, normalised into `store_orders`.

| Order state | WooCommerce | Shopify | Custom |
|---|---|---|---|
| paid | paid date set, or status processing or completed (also any custom status once paid) | financial status PAID | `paid` |
| partially refunded | paid and some refunds | PARTIALLY_REFUNDED | `partially_refunded` |
| refunded | status refunded | REFUNDED | `refunded` |
| cancelled | cancelled, failed or trash | VOIDED or EXPIRED, or cancelled | `cancelled` |
| pending | anything else | anything else | `pending` |

| Figure | Definition |
|---|---|
| Sales this month / financial year | Sum of total less refunded for paid, partly refunded and refunded orders placed in the period, rand orders only. VAT and shipping included |
| Orders this month | Orders placed this month that are not cancelled, any currency |
| Awaiting payment | Orders in the pending state |
| Sales by day | Sales as above for each of the last 30 days, by the order date in South African time |
| Best sellers | Order lines of paid and partly refunded rand orders this month, by sales |
| Sold this month (product) | Quantity on those lines, matched by SKU, or by name when the product has no SKU |

**Entries, when the store records orders in the books.** Only orders on or after the store's start date, in rand.

| Event | Entry | Date |
|---|---|---|
| Order paid (or first seen paid or partly refunded) | Debit the deposit account's ledger account with the total; credit the income source with total less VAT; credit VAT output with the VAT. Source `store_sale` | Order date |
| Refund grows | Credit the bank with the increase; debit income and VAT output in proportion to the sale. Source `store_refund` | The order's last change in the store |
| Cancelled after it was recorded | Treated as a refund of the whole total | As above |
| Refunded in full before it was recorded | Nothing; the order is marked not recorded | |

VAT: a VAT-registered business uses the VAT the store charged, at the standard rate code. When the store charged none, the total is taken to include VAT at the standard rate (total × 15 / 115, rounded half away from zero), as for income entered by hand. A business that is not registered posts no VAT, with the NONE rate. Entries carry idempotency keys (`store_sale:<order>`, `store_refund:<order>:<refunded so far>`), so a replayed or overlapping read never posts twice.

Amounts from a store are parsed as exact decimals and rounded to the cent half away from zero; text such as "R 1,234" is refused rather than guessed.

## Bank reconciliation

`internal/reconciliation`

**Suggestions for a statement line**, best first:

1. *Ledger lines already posted to this bank account* with the same amount, dated within the match window (Settings, default 7 days). Score = 80 − 5 × days apart, plus 20 if the entry's reference appears on the statement line. The app labels 80 and above *strong*, 50 to 79 *possible*, below 50 *weak*.
2. *Open invoices or bills* whose outstanding balance equals the amount, or whose number or reference appears on the statement line.
3. *Categories* used before for statement lines from the same counterparty. The counterparty key is the first two alphabetic words of the description after bank prefixes such as "POS PURCHASE" are removed.

**Matching** records which ledger lines explain a statement line. The selected lines must sit on that bank's ledger account, be unmatched, not belong to a reversed pair, and sum exactly to the statement amount. Matching never edits a journal; unmatching stamps the match as undone.

**Status** at the statement date: statement balance = ledger balance + unrecorded (on the statement, not in the ledger) − unpresented (in the ledger, not yet on the statement). Any remaining difference is shown for investigation.

## Fixed assets

`internal/costing`. Straight-line depreciation: monthly charge = (cost − residual value) ÷ useful life in months, rounded to the cent; the final month takes the remainder so the total is exact. A depreciation run charges one month for every active asset acquired before the month ended, and skips assets already charged for that month, so it can be run more than once safely.

**Recurring commitments** convert to a monthly equivalent: weekly × 52 ÷ 12, quarterly ÷ 3, annually ÷ 12.

## Cash forecast

`internal/forecasting/engine.go`. A list of dated cash movements summed into a daily closing balance, starting from today's cash in bank.

| Layer | Date | Amount |
|---|---|---|
| Open invoices | Due date + this customer's average days late over the last year (weighted by amount). Already overdue: within 7 days | Outstanding |
| Open bills | Due date. Already overdue: tomorrow | − outstanding |
| Approved purchase orders not yet billed | Expected delivery + supplier payment terms | − order total not yet billed |
| Recurring commitments | Each occurrence from the next due date | ± amount |
| VAT | 25th of the next month | − VAT owed today (estimate) |
| Run rate (optional) | Daily from the collection period (inflows) or payment period (outflows) | Trailing 90-day operating cash in and out per day, excluding transfers, opening balances, financing and investing flows, and spending already covered by recurring commitments |

**Collection and payment periods** are the amount-weighted average days from issue to payment for documents settled in the last year.

**Scenario assumptions** adjust layers explicitly: revenue change and cost change (basis points, applied to run rate and recurring items), payment delay (days, for all customers or one), one-off items, and recurring items. With no horizon given, a scenario's own horizon is used.

**Outputs**: closing balance per day, totals in and out, the balance at 30, 60 and 90 days, and the lowest balance with its date. Items are grouped weekly in the list to stay readable.

**Accuracy**: each saved snapshot's predicted balance for a target date is compared with the bank balance the ledger shows on that date once it has passed. Error = predicted − actual; the miss is |error| ÷ |actual|, averaged per horizon (for example 30, 60 and 90 days).

## Financial readiness

`internal/readiness/readiness.go`. Score = points earned ÷ 100 points available, as a percentage. A check that passes earns its points, one that partly passes earns half, one that fails earns none. **Grade**: ready at 85 and above, nearly ready at 65 to 84, not ready below 65. Next steps list the failing and partial checks.

| Category | Check | Points | Pass | Partial |
|---|---|---:|---|---|
| Record keeping (30) | Bank accounts reconciled | 8 | ≥ 95% of statement lines in the last 90 days reconciled | ≥ 70% |
| | No old unreconciled items | 4 | None older than 30 days | 5 or fewer |
| | Past months closed | 6 | No month before last month open | 2 or fewer open |
| | Nothing in suspense or uncategorised | 6 | Zero balance | Under R5,000 |
| | Debtors and creditors agree with the ledger | 6 | Open documents equal control accounts | |
| Compliance (20) | Company details complete | 5 | Registration number, address and email on file | One missing |
| | VAT registration in order | 8 | Registered with a number, or turnover below the threshold | |
| | Registration and tax documents on file | 7 | Both kinds uploaded | One kind |
| Financial health (30) | Profitable over the last 12 months | 8 | Net profit > 0 | Last three months profitable |
| | Short-term assets cover short-term debts | 6 | Current ratio ≥ 1.5 | ≥ 1.0 |
| | Cash runway | 8 | Operating and investing cash grew over three months, or ≥ 6 months of runway | ≥ 3 months |
| | Debtors are collectable | 4 | Under 10% of debtors over 90 days | Under 25% |
| | Revenue holding or growing | 4 | Last three months ≥ the three before | Some revenue |
| Reporting and controls (20) | Twelve months of records | 6 | 12 months with transactions | 6 months |
| | A cash forecast is maintained | 4 | A scenario or recent forecast snapshot exists | |
| | Management accounts produced recently | 5 | A report snapshot in the last 45 days | |
| | Finance users protect their accounts | 5 | Everyone with financial access uses two-factor sign-in | At least one does |

The readiness runway excludes financing flows, so a loan received does not count as cash generated. The dashboard runway uses total net bank movement and does include it; see the [backlog](../product/backlog.md) item to unify them.

## Financial intelligence

`internal/intelligence` ([ADR 0018](../adr/0018-financial-intelligence-engine.md)). Calculation version `fi-1`; change it whenever a rule here changes. Figures come from posted journal lines through the same report code as the statements above, so each metric agrees with its report.

**Window.** Up to the last 12 complete calendar months before the as-of date; the current month is never included. A month has records when it has posted revenue or expense lines, and bank movements when a bank account moved. A month with no records is shown as such, never as zero, and is left out of averages.

**Every metric carries** its period, source, method, assumptions, completeness (months with records ÷ months in the period), verification level and calculation time. Without enough data the value is null and `missing` says why.

**Verification**, from the cash moved through bank accounts in the metric's period: `unverified` when there is none; `transaction_matched` when 95% or more of it is matched to imported bank statement lines; `document_supported` when statements are imported but less is matched; `user_supplied` when there are no statements. `bank_connected` and `independently_verified` are never assigned.

| Group | Metrics |
|---|---|
| Revenue | Revenue (last month, three months, 12 months), growth (last three months against the three before; needs six), volatility (coefficient of variation; needs three months with revenue), largest customer's share |
| Profitability | Gross margin, net margin (12 months, accrual basis) |
| Cash flow | Operating cash flow, net cash movement, runway (cash ÷ average monthly operating and investing outflow over three months; none while cash grows), operating cash-flow volatility, cash needed for the next three months |
| Liquidity | Current assets, current liabilities, current ratio, working capital, owed by customers and suppliers (total and over 90 days), days to collect and to pay |
| Debt and commitments | Recorded borrowings (accounts of subtype long-term liability only), total liabilities, liabilities to equity, debt service coverage (operating cash flow ÷ interest and repayments on those borrowings) |
| Business performance | Top three customers' share, operating expenses and their trend |

**Health score.** Six categories, each 0 to 100 by its rule; the rules are shown in the app and in the console under Health score models.

| Category | Weight (model 1) | Rule |
|---|---:|---|
| Revenue consistency | 20 | Coefficient of variation of monthly revenue over up to 12 months (at least 3): 15% or less scores 100, 75% or more scores 0, linear between; months without revenue reduce the score in proportion |
| Cash-flow stability | 25 | Up to 60 for the share of the last 6 months (at least 3) with operating cash flow of zero or more; up to 40 for runway (growing or 6+ months 40, 3 months 20, 1 month 10) |
| Profitability | 20 | Net margin over up to 12 months: 10% or more scores 100, -20% or less scores 0, linear between |
| Debt and liability exposure | 15 | Up to 60 for the current ratio (1.5+ scores 60, 1.0 scores 35, below in proportion) and up to 40 for liabilities to equity (1.0 or less 40, 3.0 or more 0; negative equity 0) |
| Receivables | 10 | Share owed by customers that is over 90 days: 10% or less scores 100, 50% or more scores 0 |
| Record completeness | 10 | Up to 50 for months of records (12+ scores 50) and up to 50 for bank statement lines reconciled in 90 days (95%+ scores 50) |

Score = Σ(category score × weight) ÷ Σ(weights of the categories that could be scored), rounded. Coverage is the sum of those weights; below the model's minimum coverage (60) there is no score. Bands (model 1): 80 strong indicators, 65 generally positive, 45 requires attention, 25 financial pressure indicators, 0 significant concerns. Weights, bands and minimum coverage are versioned in `health_score_models`; a recorded assessment stores the model and calculation versions that produced it.

**Funding readiness.** Nine items, each complete, partial or missing with its evidence: business identity, registration information (never shown as verified), financial records, revenue history, income statement, cash-flow records, bank reconciliation, outstanding liabilities, financial statements. The readiness score above is shown with them.
