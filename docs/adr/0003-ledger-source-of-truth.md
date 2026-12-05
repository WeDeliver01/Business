# 0003. The double-entry ledger is the only source of financial figures

Status: accepted

## Context

Accounting tools that keep running totals on documents or in summary tables eventually disagree with themselves: a report says one thing, the ledger another. The product promise is that no financial number is shown without its explanation, which requires one source.

## Decision

- Every financial event posts one balanced journal entry through the ledger service: invoices, bills, payments, bank transactions, transfers, depreciation, manual journals and opening balances. The database rejects an entry whose debits and credits differ.
- Posted entries are never edited or deleted. Corrections post a reversal (allowed for manual, opening balance and depreciation entries; documents are voided, which posts their own reversal). Closed periods reject postings dated inside them.
- Reports, the dashboard, the readiness score and the forecast's opening cash read journal lines at request time. No report stores totals. Snapshots freeze a generated report as a record of what was shared, and are labelled as such.
- Documents keep only operational state (status, amount paid) that the ledger can rebuild; control-account checks compare the two and readiness reports any difference.

## Consequences

- A figure and the ledger lines behind it cannot disagree, so every figure can drill into its lines ([0005](0005-explainable-figures.md)).
- Reports cost a query over journal lines each time. Indexes on `(business_id, account_id)` and `(business_id, entry_date)` keep this fast at SME volumes; a business with millions of lines a year would need period balances maintained by the ledger service.
- Imported bank statement lines are immutable too: a database trigger rejects edits, so the statement the business uploaded is always what reconciliation compares against.
