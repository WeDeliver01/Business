# 0005. Every figure carries a drill descriptor

Status: accepted

## Context

"Never display an unexplained financial number." Owners and their accountants need to see why a number is what it is, without exporting to a spreadsheet.

## Decision

Every figure the API returns can carry a `drill` object, `{kind, params}`, that names the query producing it: the ledger filtered by account, subtype, dimension and dates; a document list; or another report. The web app maps each kind to a page and puts the params in the URL (`lib/drill.ts`), so the destination is a real, shareable view.

Dashboard metrics, report lines, ageing rows, forecast items and readiness evidence all follow this.

## Consequences

- A user clicks any number and lands on the lines that sum to it. The browser test suite asserts this for the dashboard: net profit equals the income statement, receivables and payables equal the ageing totals, revenue equals the ledger's credits less debits, and cash equals the bank ledger's closing balance.
- New figures are not done until they have a drill. Review checks for it.
