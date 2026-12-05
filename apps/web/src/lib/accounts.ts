/** Account subtypes the API accepts, grouped by type, with the label the statements use. */
export const subtypeGroups: { type: string; label: string; subtypes: [string, string][] }[] = [
  { type: "asset", label: "Assets", subtypes: [["bank", "Bank and cash"], ["current_asset", "Current asset"], ["receivable", "Receivable"], ["inventory", "Inventory"], ["fixed_asset", "Fixed asset"], ["accumulated_depreciation", "Accumulated depreciation"]] },
  { type: "liability", label: "Liabilities", subtypes: [["current_liability", "Current liability"], ["payable", "Payable"], ["tax", "Tax"], ["long_term_liability", "Long-term liability"]] },
  { type: "equity", label: "Equity", subtypes: [["equity", "Equity"], ["retained_earnings", "Retained earnings"]] },
  { type: "revenue", label: "Income", subtypes: [["revenue", "Revenue"], ["other_income", "Other income"]] },
  { type: "expense", label: "Expenses", subtypes: [["cost_of_sales", "Cost of sales"], ["operating_expense", "Operating expense"], ["depreciation", "Depreciation"], ["interest", "Interest"], ["income_tax", "Income tax"], ["other_expense", "Other expense"]] },
];

export const subtypeLabel: Record<string, string> = Object.fromEntries(subtypeGroups.flatMap((g) => g.subtypes));
