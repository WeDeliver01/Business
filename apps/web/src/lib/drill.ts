import type { Schemas } from "./api/client";

export type Drill = Schemas["Drill"];

const reportRoutes: Record<string, string> = {
  "profit-and-loss": "finance/reports/profit-and-loss",
  profit_and_loss: "finance/reports/profit-and-loss",
  "balance-sheet": "finance/reports/balance-sheet",
  balance_sheet: "finance/reports/balance-sheet",
  "cash-flow": "finance/reports/cash-flow",
  cash_flow: "finance/reports/cash-flow",
  "trial-balance": "finance/reports/trial-balance",
  trial_balance: "finance/reports/trial-balance",
  vat: "finance/reports/vat",
  "aged-receivables": "finance/reports/aged-receivables",
  aged_receivables: "finance/reports/aged-receivables",
  "aged-payables": "finance/reports/aged-payables",
  aged_payables: "finance/reports/aged-payables",
  profitability: "finance/reports/profitability",
  "break-even": "finance/reports/break-even",
  break_even: "finance/reports/break-even",
  forecast: "finance/forecasting",
  readiness: "finance/readiness",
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
      return withQs("finance/transactions");
    case "invoices":
      return withQs("finance/invoices");
    case "bills":
      return withQs("finance/expenses");
    case "bank_transactions":
      return withQs("finance/banking/transactions");
    case "reconciliation":
      return withQs("finance/banking");
    case "purchase_orders":
      return withQs("procurement/orders");
    case "accounting_periods":
      return withQs("finance/accounting/periods");
    case "settings":
      return withQs("settings");
    default: {
      const r = reportRoutes[drill.kind];
      return r ? withQs(r) : null;
    }
  }
}
