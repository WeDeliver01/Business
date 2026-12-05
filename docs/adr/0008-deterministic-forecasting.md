# 0008. Deterministic, itemised cash forecasting

Status: accepted

## Context

A forecast an owner cannot question is a forecast they cannot act on. Statistical or machine-learned models give a curve without reasons, and SMEs rarely have enough history to train them honestly.

## Decision

The forecast is a list of dated cash movements, each with its source and basis, summed into a daily balance from today's bank ledger. Layers, in order: open invoices (shifted by each customer's actual payment delay), open bills, approved purchase orders not yet billed, recurring commitments, VAT due, and a run rate for business not yet documented. Scenarios adjust these layers with explicit assumptions (revenue change, cost change, payment delays, one-off and recurring items). Saved snapshots are later compared with what actually happened to report accuracy. Rules: [calculations](../reference/calculations.md#cash-forecast).

## Consequences

- Every point on the chart can be traced to items, and every item to a document or a stated rule.
- The run rate is the only extrapolated layer, it is labelled as such and can be switched off.
- The forecast will not anticipate seasonality the business has not recorded as a commitment or scenario. Accuracy tracking makes that visible instead of hiding it.
