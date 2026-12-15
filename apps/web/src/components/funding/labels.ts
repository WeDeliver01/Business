export const fundingTypeLabels: Record<string, string> = {
  business_loan: "Business loan", asset_finance: "Asset finance", invoice_finance: "Invoice finance",
  purchase_order_finance: "Purchase order finance", equity_investment: "Equity investment", not_sure: "Not sure yet", other: "Other",
};

export const purposeLabels: Record<string, string> = {
  working_capital: "Working capital", equipment: "Equipment", inventory: "Inventory", expansion: "Expansion",
  operational_expenses: "Operational expenses", property: "Property", invoice_financing: "Invoice financing", other: "Other",
};

export const timeframeLabels: Record<string, string> = {
  within_1_month: "Within a month", "1_to_3_months": "1 to 3 months", "3_to_6_months": "3 to 6 months",
  "6_to_12_months": "6 to 12 months", exploring: "Just exploring",
};

export const interestTone: Record<string, "good" | "warning" | "critical" | "neutral" | "accent"> = {
  submitted: "accent", under_review: "accent", awaiting_information: "warning", opportunity_identified: "good",
  application_available: "good", application_submitted: "good", closed: "neutral", withdrawn: "neutral",
};

export const categoryLabels: Record<string, string> = {
  business_profile: "Business profile", financial_statements: "Financial statements", cash_flow: "Cash flow",
  receivables_payables: "Receivables and payables", financial_health: "Financial health assessment",
  funding_readiness: "Funding readiness", bank_reconciliation_status: "Bank reconciliation status",
};
