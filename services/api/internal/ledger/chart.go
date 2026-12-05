package ledger

// TemplateAccount is one row of the default South African SME chart of accounts.
type TemplateAccount struct {
	Code, Name, Type, Subtype string
	SystemKey                 string
	CostBehaviour             string
}

// SystemKeys the platform posts to automatically. They cannot be deleted or retyped.
const (
	KeyAR               = "accounts_receivable"
	KeyAP               = "accounts_payable"
	KeyVATOutput        = "vat_output"
	KeyVATInput         = "vat_input"
	KeyRetainedEarnings = "retained_earnings"
	KeyOpeningBalance   = "opening_balance"
	KeySales            = "sales"
	KeyCostOfSales      = "cost_of_sales"
	KeyUncategorised    = "uncategorised_expense"
	KeySuspense         = "suspense"
	KeyBankCharges      = "bank_charges"
	KeyDepreciation     = "depreciation"
)

// DefaultChart is a lean chart for a South African SME. Businesses edit and extend it.
var DefaultChart = []TemplateAccount{
	{"1050", "Petty cash", "asset", "bank", "", ""},
	{"1100", "Accounts receivable", "asset", "receivable", KeyAR, ""},
	{"1150", "Prepayments and deposits", "asset", "current_asset", "", ""},
	{"1200", "Inventory", "asset", "inventory", "", ""},
	{"1500", "Vehicles", "asset", "fixed_asset", "", ""},
	{"1510", "Accumulated depreciation: vehicles", "asset", "accumulated_depreciation", "", ""},
	{"1520", "Plant and equipment", "asset", "fixed_asset", "", ""},
	{"1530", "Accumulated depreciation: plant and equipment", "asset", "accumulated_depreciation", "", ""},
	{"1540", "Computer equipment", "asset", "fixed_asset", "", ""},
	{"1550", "Accumulated depreciation: computer equipment", "asset", "accumulated_depreciation", "", ""},
	{"1560", "Furniture and fittings", "asset", "fixed_asset", "", ""},
	{"1570", "Accumulated depreciation: furniture and fittings", "asset", "accumulated_depreciation", "", ""},
	{"1990", "Suspense", "asset", "current_asset", KeySuspense, ""},
	{"2000", "Accounts payable", "liability", "payable", KeyAP, ""},
	{"2100", "Accrued expenses", "liability", "current_liability", "", ""},
	{"2150", "PAYE, UIF and SDL payable", "liability", "current_liability", "", ""},
	{"2200", "VAT output", "liability", "tax", KeyVATOutput, ""},
	{"2210", "VAT input", "liability", "tax", KeyVATInput, ""},
	{"2300", "Income tax payable", "liability", "tax", "", ""},
	{"2400", "Credit card", "liability", "current_liability", "", ""},
	{"2500", "Loans from shareholders", "liability", "long_term_liability", "", ""},
	{"2600", "Long-term loans", "liability", "long_term_liability", "", ""},
	{"2700", "Vehicle and asset finance", "liability", "long_term_liability", "", ""},
	{"3000", "Share capital / owner's capital", "equity", "equity", "", ""},
	{"3100", "Owner's drawings", "equity", "equity", "", ""},
	{"3200", "Retained earnings", "equity", "retained_earnings", KeyRetainedEarnings, ""},
	{"3900", "Opening balance equity", "equity", "equity", KeyOpeningBalance, ""},
	{"4000", "Sales", "revenue", "revenue", KeySales, ""},
	{"4100", "Service revenue", "revenue", "revenue", "", ""},
	{"4500", "Other income", "revenue", "other_income", "", ""},
	{"4600", "Interest received", "revenue", "other_income", "", ""},
	{"5000", "Cost of sales", "expense", "cost_of_sales", KeyCostOfSales, "variable"},
	{"5100", "Materials and stock purchases", "expense", "cost_of_sales", "", "variable"},
	{"5200", "Direct labour", "expense", "cost_of_sales", "", "variable"},
	{"5300", "Freight and delivery inward", "expense", "cost_of_sales", "", "variable"},
	{"5400", "Subcontractors", "expense", "cost_of_sales", "", "variable"},
	{"6000", "Advertising and marketing", "expense", "operating_expense", "", "fixed"},
	{"6050", "Bank charges", "expense", "operating_expense", KeyBankCharges, "fixed"},
	{"6100", "Computer and software", "expense", "operating_expense", "", "fixed"},
	{"6150", "Accounting and consulting fees", "expense", "operating_expense", "", "fixed"},
	{"6200", "Electricity and water", "expense", "operating_expense", "", "fixed"},
	{"6250", "Fuel and oil", "expense", "operating_expense", "", "variable"},
	{"6300", "Insurance", "expense", "operating_expense", "", "fixed"},
	{"6350", "Legal fees", "expense", "operating_expense", "", "fixed"},
	{"6400", "Motor vehicle expenses", "expense", "operating_expense", "", "variable"},
	{"6450", "Office supplies and stationery", "expense", "operating_expense", "", "fixed"},
	{"6500", "Rent", "expense", "operating_expense", "", "fixed"},
	{"6550", "Repairs and maintenance", "expense", "operating_expense", "", "fixed"},
	{"6600", "Salaries and wages", "expense", "operating_expense", "", "fixed"},
	{"6650", "Staff welfare", "expense", "operating_expense", "", "fixed"},
	{"6700", "Telephone and internet", "expense", "operating_expense", "", "fixed"},
	{"6750", "Travel and accommodation", "expense", "operating_expense", "", "fixed"},
	{"6800", "Training", "expense", "operating_expense", "", "fixed"},
	{"6850", "Subscriptions and memberships", "expense", "operating_expense", "", "fixed"},
	{"6900", "Cleaning", "expense", "operating_expense", "", "fixed"},
	{"6950", "Security", "expense", "operating_expense", "", "fixed"},
	{"7000", "Depreciation", "expense", "depreciation", KeyDepreciation, "fixed"},
	{"7100", "Interest paid", "expense", "interest", "", "fixed"},
	{"7200", "Income tax", "expense", "income_tax", "", ""},
	{"7300", "Penalties and fines", "expense", "other_expense", "", "fixed"},
	{"7400", "Bad debts", "expense", "operating_expense", "", "fixed"},
	{"7500", "Uncategorised expenses", "expense", "operating_expense", KeyUncategorised, "fixed"},
}

// SubtypeType maps each subtype to its account type; the API rejects mismatches.
var SubtypeType = map[string]string{
	"bank": "asset", "current_asset": "asset", "receivable": "asset", "inventory": "asset",
	"fixed_asset": "asset", "accumulated_depreciation": "asset",
	"current_liability": "liability", "payable": "liability", "tax": "liability", "long_term_liability": "liability",
	"equity": "equity", "retained_earnings": "equity",
	"revenue": "revenue", "other_income": "revenue",
	"cost_of_sales": "expense", "operating_expense": "expense", "depreciation": "expense", "interest": "expense",
	"income_tax": "expense", "other_expense": "expense",
}

// CashFlowCategory is the default classification of a counterpart account in the cash-flow
// statement when the account does not set one explicitly.
func CashFlowCategory(subtype string, explicit *string) string {
	if explicit != nil && *explicit != "" {
		return *explicit
	}
	switch subtype {
	case "fixed_asset", "accumulated_depreciation":
		return "investing"
	case "long_term_liability", "equity", "retained_earnings":
		return "financing"
	}
	return "operating"
}

// DebitNormal reports whether an account type carries a debit balance.
func DebitNormal(accountType string) bool { return accountType == "asset" || accountType == "expense" }
