package intelligence

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
	"github.com/wedeliver01/business-os/services/api/internal/readiness"
)

// Disclaimer travels with every assessment, so it is never shown without it.
const Disclaimer = "An internal assessment calculated from the business's own records with weights that are a starting hypothesis, " +
	"not a validated credit-risk model. It is not a credit score, a lender's risk category or a decision about credit."

// HealthAssessment is the financial health assessment as of a date.
type HealthAssessment struct {
	AsOf               web.Date `json:"as_of"`
	ModelVersion       int      `json:"model_version"`
	CalculationVersion string   `json:"calculation_version"`
	// Score is 0 to 100, or null when the categories with enough data carry less weight than the
	// model's minimum coverage.
	Score               *int             `json:"score"`
	Classification      string           `json:"classification"`
	ClassificationLabel string           `json:"classification_label"`
	Coverage            int              `json:"coverage"`
	MinCoverage         int              `json:"min_coverage"`
	Categories          []CategoryScore  `json:"categories"`
	DataQuality         DataQuality      `json:"data_quality"`
	Months              []FinancialMonth `json:"months"`
	Bands               []Band           `json:"bands"`
	Disclaimer          string           `json:"disclaimer"`
	GeneratedAt         time.Time        `json:"generated_at"`
}

// ActiveModel is the health score configuration in force.
func ActiveModel(ctx context.Context, q database.Querier) (*Model, error) {
	var version, minCov int
	var weights, bands []byte
	var notes string
	err := q.QueryRow(ctx, `SELECT version, weights, bands, min_coverage, notes FROM health_score_models WHERE status = 'active'`).
		Scan(&version, &weights, &bands, &minCov, &notes)
	if database.NotFound(err) {
		return nil, httpx.E(503, "no_active_model", "no financial health model is active")
	}
	if err != nil {
		return nil, err
	}
	return ParseModel(version, weights, bands, minCov, notes)
}

func scored(s int) *int { return &s }

// health scores each category from the gathered facts.
func (f *facts) health(m *Model) *HealthAssessment {
	cats := make([]CategoryScore, 0, len(categoryInfo))
	add := func(key string, score *int, evidence string, metrics ...string) {
		for _, c := range categoryInfo {
			if c.key == key {
				st := "scored"
				if score == nil {
					st = "insufficient_data"
				}
				cats = append(cats, CategoryScore{Key: key, Label: c.label, Score: score, Status: st, Evidence: evidence, Rule: c.rule, Metrics: metrics})
			}
		}
	}

	// Revenue consistency.
	if len(f.months) < 3 {
		add(CatRevenue, nil, "Fewer than three complete months of records.", "revenue_volatility")
	} else {
		vals := make([]int64, len(f.months))
		zero := 0
		for i, mo := range f.months {
			vals[i] = mo.Revenue
			if mo.Revenue <= 0 {
				zero++
			}
		}
		ev := fmt.Sprintf("No revenue recorded in the last %d complete months.", len(vals))
		if cov, ok := VariationBP(vals); ok {
			ev = fmt.Sprintf("Monthly revenue varied by %s of its average over %d complete months.", pctString(cov), len(vals))
			if zero > 0 {
				ev = fmt.Sprintf("Monthly revenue varied by %s of its average over %d complete months; %d had no revenue.", pctString(cov), len(vals), zero)
			}
		}
		add(CatRevenue, scored(RevenueScore(vals)), ev, "revenue_volatility", "annual_revenue")
	}

	// Cash-flow stability.
	recent := f.months
	if len(recent) > 6 {
		recent = recent[len(recent)-6:]
	}
	switch {
	case len(recent) < 3:
		add(CatCashFlow, nil, "Fewer than three complete months of records.", "operating_cash_flow")
	case f.bankTTM.Total == 0:
		add(CatCashFlow, nil, "No bank movements are recorded, so cash flow cannot be assessed.", "operating_cash_flow")
	default:
		ops := make([]int64, len(recent))
		nonNeg := 0
		for i, mo := range recent {
			ops[i] = mo.OperatingCash
			if mo.OperatingCash >= 0 {
				nonNeg++
			}
		}
		burn := -(f.cf3.Operating.TotalCents + f.cf3.Investing.TotalCents) / 3
		runway := int64(-1)
		rv := "cash grew over the last three months"
		if burn > 0 {
			runway = money.MulDiv(f.cf3.ClosingCash, 10, burn)
			rv = fmt.Sprintf("about %d.%d months of cash at the recent outflow", runway/10, runway%10)
		}
		add(CatCashFlow, scored(CashFlowScore(ops, runway)), fmt.Sprintf("Operating cash flow was zero or more in %d of the last %d complete months; %s.", nonNeg, len(ops), rv),
			"operating_cash_flow", "cash_runway")
	}

	// Profitability.
	if len(f.months) == 0 || f.ttm.Revenue.TotalCents <= 0 || f.ttm.NetMarginBP == nil {
		add(CatProfit, nil, "No revenue recorded in the window.", "net_margin")
	} else {
		add(CatProfit, scored(ProfitScore(*f.ttm.NetMarginBP)), fmt.Sprintf("Net margin of %s on revenue of %s over %d complete months.",
			pctString(*f.ttm.NetMarginBP), money.Format(f.ttm.Revenue.TotalCents), len(f.months)), "net_margin", "net_profit")
	}

	// Debt and liability exposure.
	if f.bs.TotalAssets == 0 && f.bs.TotalLiabilities == 0 {
		add(CatDebt, nil, "No assets or liabilities recorded.", "current_ratio", "debt_to_equity")
	} else {
		parts := []string{}
		if f.bs.CurrentRatioBP != nil {
			cr := *f.bs.CurrentRatioBP
			parts = append(parts, fmt.Sprintf("current ratio %d.%02d", cr/10000, (cr%10000)/100))
		} else {
			parts = append(parts, "no current liabilities")
		}
		switch {
		case f.bs.Equity.TotalCents <= 0:
			parts = append(parts, "equity is "+money.Format(f.bs.Equity.TotalCents)+", so liabilities exceed what the business owns")
		case f.bs.DebtToEquityBP != nil:
			d := *f.bs.DebtToEquityBP
			parts = append(parts, fmt.Sprintf("liabilities %d.%02d times equity", d/10000, (d%10000)/100))
		}
		add(CatDebt, scored(DebtScore(f.bs.CurrentRatioBP, f.bs.DebtToEquityBP, f.bs.Equity.TotalCents)), capitalise(strings.Join(parts, "; "))+".",
			"current_ratio", "debt_to_equity", "recorded_debt")
	}

	// Receivables.
	switch {
	case len(f.months) == 0 || f.ttm.Revenue.TotalCents <= 0:
		add(CatReceivables, nil, "No revenue recorded in the window.", "receivables_over_90")
	case f.ar.Totals.Total <= 0:
		add(CatReceivables, scored(100), "Nothing is owed by customers.", "receivables_outstanding")
	default:
		share, _ := money.Ratio(f.ar.Totals.D90Plus, f.ar.Totals.Total)
		add(CatReceivables, scored(ReceivablesScore(share)), fmt.Sprintf("%s of the %s owed by customers is more than 90 days overdue.",
			pctString(share), money.Format(f.ar.Totals.Total)), "receivables_over_90", "days_to_collect")
	}

	// Completeness: always assessable.
	reconciled := int64(-1)
	recon := "no bank statement lines imported in the last 90 days"
	if f.bank90.Lines > 0 {
		reconciled, _ = money.Ratio(f.bank90.Matched, f.bank90.Total)
		recon = pctString(reconciled) + " of bank statement lines in the last 90 days reconciled"
	}
	add(CatCompleteness, scored(CompletenessScore(f.historyMths, reconciled)), fmt.Sprintf("%d months of records; %s.", f.historyMths, recon))

	score, coverage, band := Combine(m, cats)
	return &HealthAssessment{AsOf: web.D(f.asOf), ModelVersion: m.Version, CalculationVersion: CalculationVersion, Score: score,
		Classification: band.Key, ClassificationLabel: band.Label, Coverage: coverage, MinCoverage: m.MinCoverage, Categories: cats,
		DataQuality: f.dataQuality(), Months: f.months, Bands: m.Bands, Disclaimer: Disclaimer, GeneratedAt: f.generated}
}

func capitalise(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}

// Health runs the assessment with the active model.
func Health(ctx context.Context, q database.Querier, asOf time.Time) (*HealthAssessment, error) {
	m, err := ActiveModel(ctx, q)
	if err != nil {
		return nil, err
	}
	f, err := gather(ctx, q, asOf)
	if err != nil {
		return nil, err
	}
	return f.health(m), nil
}

// ---- funding readiness ------------------------------------------------------------------------------

// ReadinessItem is one thing a funder will ask for and whether the records can supply it.
type ReadinessItem struct {
	Key            string `json:"key"`
	Label          string `json:"label"`
	Status         string `json:"status"` // complete | partial | missing
	Result         string `json:"result"`
	Recommendation string `json:"recommendation,omitempty"`
	Link           string `json:"link,omitempty"`
}

// FundingReadiness says whether a business has what it needs to prepare a funding application.
// It assesses the records, not the business's creditworthiness, and approves nothing.
type FundingReadiness struct {
	AsOf            web.Date        `json:"as_of"`
	Items           []ReadinessItem `json:"items"`
	Complete        int             `json:"complete"`
	Total           int             `json:"total"`
	Summary         string          `json:"summary"`
	Recommendations []string        `json:"recommendations"`
	// The evidence-based readiness score (ADR 0009), for the full list of checks.
	ReadinessScore int       `json:"readiness_score"`
	ReadinessGrade string    `json:"readiness_grade"`
	Disclaimer     string    `json:"disclaimer"`
	GeneratedAt    time.Time `json:"generated_at"`
}

const readinessDisclaimer = "Shows whether the records needed for a funding application are available. It is not a credit assessment and does not mean a funder will approve an application."

// Readiness assesses the records against what a funding application needs.
func Readiness(ctx context.Context, q database.Querier, asOf time.Time) (*FundingReadiness, error) {
	f, err := gather(ctx, q, asOf)
	if err != nil {
		return nil, err
	}
	out := &FundingReadiness{AsOf: web.D(asOf), Disclaimer: readinessDisclaimer, GeneratedAt: f.generated, Recommendations: []string{}}
	add := func(key, label, status, result, rec, link string) {
		if status == "complete" {
			rec = ""
		}
		out.Items = append(out.Items, ReadinessItem{Key: key, Label: label, Status: status, Result: result, Recommendation: rec, Link: link})
		if status == "complete" {
			out.Complete++
		} else if rec != "" {
			out.Recommendations = append(out.Recommendations, rec)
		}
	}
	tier := func(ok, part bool) string {
		switch {
		case ok:
			return "complete"
		case part:
			return "partial"
		}
		return "missing"
	}

	var legal string
	var reg, addr, email, industry *string
	if err := q.QueryRow(ctx, `SELECT legal_name, registration_number, address, email, industry FROM businesses WHERE id = app_business_id()`).
		Scan(&legal, &reg, &addr, &email, &industry); err != nil {
		return nil, err
	}
	var gaps []string
	for i, s := range []*string{reg, addr, email, industry} {
		if s == nil || strings.TrimSpace(*s) == "" {
			gaps = append(gaps, []string{"registration number", "address", "email", "industry"}[i])
		}
	}
	result := "Complete"
	if len(gaps) > 0 {
		result = "Missing: " + strings.Join(gaps, ", ")
	}
	add("business_identity", "Business identity", tier(len(gaps) == 0, len(gaps) <= 2), result, "Complete the business profile.", "/settings")

	var regDocs, statements int64
	if err := q.QueryRow(ctx, `SELECT count(*) FILTER (WHERE category = 'registration'),
		count(*) FILTER (WHERE category IN ('financial_statement','management_accounts')) FROM documents WHERE deleted_at IS NULL`).Scan(&regDocs, &statements); err != nil {
		return nil, err
	}
	hasReg := reg != nil && strings.TrimSpace(*reg) != ""
	switch {
	case hasReg && regDocs > 0:
		// Never "verified": nobody has checked it against the CIPC register.
		add("registration_information", "Registration information", "complete", "On file with a registration document (not independently verified)", "", "/documents")
	case hasReg:
		add("registration_information", "Registration information", "partial", "Registration number recorded; no registration document uploaded", "Upload the company registration certificate.", "/documents")
	default:
		add("registration_information", "Registration information", "missing", "No registration number", "Add the company registration number and upload the certificate.", "/settings")
	}

	add("financial_records", "Financial records", tier(f.historyMths >= 12, f.historyMths >= 6), countMonths(f.historyMths)+" available",
		"Capture earlier months so twelve months of records are available.", "/finance/banking")

	revMonths := 0
	for _, m := range f.months {
		if m.Revenue > 0 {
			revMonths++
		}
	}
	add("revenue_history", "Revenue history", tier(revMonths >= 6, revMonths > 0), countMonths(revMonths)+" with revenue recorded",
		"Record sales as invoices or income so revenue history is available.", "/finance/invoices")

	recent := f.months
	if len(recent) > 3 {
		recent = recent[len(recent)-3:]
	}
	plMonths, cashMonths := 0, 0
	for _, m := range recent {
		if m.Revenue != 0 && m.OperatingExpenses != 0 {
			plMonths++
		}
		if m.HasBank {
			cashMonths++
		}
	}
	add("profit_and_loss", "Profit and loss", tier(len(recent) == 3 && plMonths == 3, plMonths > 0),
		fmt.Sprintf("Revenue and expenses recorded in %d of the last %d complete months", plMonths, len(recent)),
		"Complete outstanding financial records for recent months.", "/finance/reports/profit-and-loss")
	add("cash_flow_records", "Cash-flow records", tier(len(recent) == 3 && cashMonths == 3, cashMonths > 0),
		fmt.Sprintf("Bank movements recorded in %d of the last %d complete months", cashMonths, len(recent)),
		"Import bank statements for every recent month.", "/finance/banking/imports")

	if f.bank90.Lines == 0 {
		add("bank_reconciliation", "Bank reconciliation", "missing", "No statements imported in the last 90 days (bank feeds not connected)",
			"Import and reconcile bank transactions.", "/finance/banking")
	} else {
		r, _ := money.Ratio(f.bank90.Matched, f.bank90.Total)
		add("bank_reconciliation", "Bank reconciliation", tier(r >= 9500, r >= 7000), pctString(r)+" of the last 90 days reconciled (statements imported; bank feeds not connected)",
			"Reconcile bank transactions.", "/finance/banking/reconcile")
	}

	switch {
	case f.ap.Difference != 0:
		add("outstanding_liabilities", "Outstanding liabilities", "missing", "Open supplier bills differ from the ledger by "+money.Format(abs(f.ap.Difference)),
			"Update supplier balances so bills agree with the ledger.", "/finance/reports/aged-payables")
	case f.borrowings != 0:
		add("outstanding_liabilities", "Outstanding liabilities", "complete", money.Format(f.borrowings)+" of borrowings recorded; supplier balances agree with the ledger", "", "")
	default:
		add("outstanding_liabilities", "Outstanding liabilities", "partial", "No borrowings recorded; supplier balances agree with the ledger",
			"Confirm outstanding liabilities: record any loans, overdrafts or asset finance.", "/finance/money")
	}
	add("financial_statements", "Financial statements on file", tier(statements > 0, false), plural(statements, "statement or management pack uploaded", "statements or management packs uploaded"),
		"Upload missing financial statements (annual statements or management accounts).", "/documents")

	out.Total = len(out.Items)
	switch {
	case out.Complete == out.Total:
		out.Summary = "The records a funding application usually asks for are available."
	case out.Complete*2 >= out.Total:
		out.Summary = fmt.Sprintf("%d of %d items are complete. Finish the rest before preparing an application.", out.Complete, out.Total)
	default:
		out.Summary = fmt.Sprintf("%d of %d items are complete. A funder would find gaps; start with the recommendations.", out.Complete, out.Total)
	}
	a, err := readiness.Assess(ctx, q, asOf)
	if err != nil {
		return nil, err
	}
	out.ReadinessScore, out.ReadinessGrade = a.Score, a.Grade
	return out, nil
}

func abs(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}

func countMonths(n int) string { return plural(int64(n), "month", "months") }

func plural(n int64, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", n, many)
}

// Summary is every metric with its data quality.
type Summary struct {
	AsOf               web.Date         `json:"as_of"`
	CalculationVersion string           `json:"calculation_version"`
	Window             MetricPeriod     `json:"window"`
	Groups             []MetricGroup    `json:"groups"`
	Months             []FinancialMonth `json:"months"`
	DataQuality        DataQuality      `json:"data_quality"`
	GeneratedAt        time.Time        `json:"generated_at"`
}

// Metrics computes the summary, optionally narrowed to some groups.
func Metrics(ctx context.Context, q database.Querier, asOf time.Time, only ...string) (*Summary, error) {
	f, err := gather(ctx, q, asOf)
	if err != nil {
		return nil, err
	}
	s := &Summary{AsOf: web.D(asOf), CalculationVersion: CalculationVersion, Window: f.window, Months: f.months, DataQuality: f.dataQuality(), GeneratedAt: f.generated}
	for _, g := range f.groups() {
		if len(only) == 0 || contains(only, g.Key) {
			s.Groups = append(s.Groups, g)
		}
	}
	return s, nil
}

func contains(list []string, s string) bool {
	for _, v := range list {
		if v == s {
			return true
		}
	}
	return false
}
