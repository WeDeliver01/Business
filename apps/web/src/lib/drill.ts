import type { Schemas } from "./api/client";

export type Drill = Schemas["Drill"];

const reportRoutes: Record<string, string> = {
  "profit-and-loss": "reports/profit-and-loss",
  profit_and_loss: "reports/profit-and-loss",
  "balance-sheet": "reports/balance-sheet",
  balance_sheet: "reports/balance-sheet",
  "cash-flow": "reports/cash-flow",
  cash_flow: "reports/cash-flow",
  "trial-balance": "reports/trial-balance",
  trial_balance: "reports/trial-balance",
  vat: "reports/vat",
  "aged-receivables": "reports/aged-receivables",
  aged_receivables: "reports/aged-receivables",
  "aged-payables": "reports/aged-payables",
  aged_payables: "reports/aged-payables",
  profitability: "reports/profitability",
  "break-even": "reports/break-even",
  break_even: "reports/break-even",
  forecast: "forecasting",
  readiness: "readiness",
};

/**
 * Every figure the API returns carries a drill descriptor: the query that reproduces it. This
 * maps a descriptor to the screen that runs that query, so no number is ever a dead end.
 */
export function drillHref(businessId: string, drill: Drill | null | undefined): string | null {
  if (!drill) return null;
  const qs = new URLSearchParams(drill.params ?? {}).toString();
  const base = `/b/${businessId}`;
  const withQs = (p: string) => (qs ? `${base}/${p}?${qs}` : `${base}/${p}`);
  switch (drill.kind) {
    case "ledger":
      return withQs("transactions");
    case "invoices":
      return withQs("invoices");
    case "bills":
      return withQs("expenses");
    case "bank_transactions":
      return withQs("banking/transactions");
    case "reconciliation":
      return withQs("banking");
    case "purchase_orders":
      return withQs("procurement/orders");
    case "accounting_periods":
      return withQs("finances/periods");
    case "settings":
      return withQs("settings");
    default: {
      const r = reportRoutes[drill.kind];
      return r ? withQs(r) : null;
    }
  }
}
