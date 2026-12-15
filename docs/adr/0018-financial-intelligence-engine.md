# 0018. A deterministic financial intelligence engine with a configurable score

Status: accepted

## Context

Businesses want to know how healthy their finances look and what a funder would see. A score is easy to produce and easy to get wrong: one that hides missing data, mixes in guesses, or changes meaning without notice would mislead the business and anyone it is shown to. Any AI-written commentary must sit on figures that can be checked.

## Decision

- **Every figure comes from the ledger, deterministically.** The engine reads the same posted journal lines as the reports (ADR 0003) and reuses the report code for the income statement, balance sheet, cash flow and ageing, so a metric always agrees with the report it is drawn from. The same records give the same answer.
- **Each metric says how far it can be relied on.** A metric carries its period, source, method, assumptions, completeness (the share of months with records), a verification level and the time it was calculated. Verification levels are unverified, user supplied, document supported, transaction matched (reconciled against bank statement lines), bank connected and independently verified; the last two are never assigned because no bank feed or independent check exists yet. A metric without enough data has no value and says why. Months without records are shown as such, never as zero.
- **The health score is configuration.** Six categories (revenue consistency, cash-flow stability, profitability, debt and liability exposure, receivables, record completeness) are scored 0 to 100 by rules in code, named by a calculation version (`fi-1`). Their weights (20, 25, 20, 15, 10, 10), the classification bands and the minimum coverage needed for a score live in `health_score_models`, versioned: a new version is a draft until activated, and an active or retired version cannot be edited. A category without enough data is left out and the score is computed from the rest, reweighted; below the minimum coverage (60%) there is no score.
- **Stored assessments are reproducible.** Recording an assessment stores the result with the model version and calculation version that produced it.
- **Funding readiness is a checklist, not a judgement.** Nine items (identity, registration, records, revenue history, income statement, cash-flow records, reconciliation, liabilities, statements) are complete, partial or missing, each with the evidence and the next step, alongside the existing readiness score (ADR 0009).
- **Words are careful.** Classifications are "indicators", every view carries a disclaimer that this is not a credit assessment or a lending decision, and nothing says a business qualifies for anything.
- **AI, when it comes, sits on top.** It may explain these figures; it may not produce them.

## Consequences

- Figures are explainable and testable; tests check that the engine agrees with the reports.
- The starting weights and bands are a hypothesis from the product specification, not a validated credit-risk model. They need methodology review before the score is shown to anyone outside the business, and changing them is a console action, not a deploy.
- The engine computes on request. For large books this may need caching or snapshots later.
