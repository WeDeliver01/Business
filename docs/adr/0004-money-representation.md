# 0004. Money as integer cents, rates as basis points

Status: accepted

## Context

Floating point cannot represent most decimal amounts exactly, and rounding drift in a ledger is a correctness bug, not a cosmetic one.

## Decision

- Amounts are `int64` cents in Go, `bigint` in Postgres and integers in JSON (`*_cents`). One currency per business (ZAR by default).
- Percentages and rates are integer basis points (`*_bp`): 15% VAT is 1500.
- Quantities and unit prices that need fractions are decimal strings in JSON and `numeric` in Postgres, multiplied out with `math/big` and rounded half away from zero to the cent once per line.
- VAT is calculated per line and rounded per line, which is how SARS-compliant invoices state it.
- Allocations that must sum exactly (depreciation, splits) give the remainder to the last part.

## Consequences

- Totals add up to the cent everywhere: the test suite asserts that reports equal the sum of their lines and that ledgers balance.
- Clients must format cents for display; the web app does this in one place (`lib/format.ts`).
