/** Every report: its route slug, API path, the query it takes, and whether it can be saved as a snapshot. */
export type ReportDef = {
  slug: string; title: string; blurb: string; path: string;
  params: "range" | "as_of" | "range_dimension"; compare?: ("previous_period" | "previous_year")[]; snapshot?: string; perm?: string;
};

export const reports: ReportDef[] = [
  { slug: "profit-and-loss", title: "Profit and loss", blurb: "Income less expenses for a period, with margins.", path: "/reports/profit-and-loss", params: "range", compare: ["previous_period", "previous_year"], snapshot: "profit_and_loss" },
  { slug: "balance-sheet", title: "Balance sheet", blurb: "What the business owns and owes on a date.", path: "/reports/balance-sheet", params: "as_of", compare: ["previous_year"], snapshot: "balance_sheet" },
  { slug: "cash-flow", title: "Cash flow", blurb: "Where cash came from and went, by operating, investing and financing.", path: "/reports/cash-flow", params: "range", snapshot: "cash_flow" },
  { slug: "trial-balance", title: "Trial balance", blurb: "Every account's debits, credits and balance. Proves the books balance.", path: "/reports/trial-balance", params: "as_of", snapshot: "trial_balance" },
  { slug: "vat", title: "VAT return", blurb: "Output and input VAT by rate, checked against the VAT accounts.", path: "/reports/vat", params: "range", snapshot: "vat" },
  { slug: "aged-receivables", title: "Aged receivables", blurb: "Who owes you, and how late they are.", path: "/reports/aged-receivables", params: "as_of", snapshot: "aged_receivables" },
  { slug: "aged-payables", title: "Aged payables", blurb: "Who you owe, and when it falls due.", path: "/reports/aged-payables", params: "as_of", snapshot: "aged_payables" },
  { slug: "profitability", title: "Profitability", blurb: "Margin by customer, project, job, cost centre or product.", path: "/reports/profitability", params: "range_dimension" },
  { slug: "break-even", title: "Break-even", blurb: "Sales needed to cover fixed costs, and the margin of safety.", path: "/reports/break-even", params: "range" },
];

export const reportBySlug = Object.fromEntries(reports.map((r) => [r.slug, r]));
export const reportBySnapshot = Object.fromEntries(reports.filter((r) => r.snapshot).map((r) => [r.snapshot!, r]));
