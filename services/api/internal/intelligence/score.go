package intelligence

import (
	"encoding/json"
	"fmt"
	"math/big"
	"sort"
)

// CalculationVersion names the rules in this file and engine.go. Change it whenever a rule
// changes, so a stored assessment says which rules produced it.
const CalculationVersion = "fi-1"

// Category keys, as the health score model's weights name them.
const (
	CatRevenue      = "revenue_consistency"
	CatCashFlow     = "cash_flow_stability"
	CatProfit       = "profitability"
	CatDebt         = "debt_exposure"
	CatReceivables  = "receivables"
	CatCompleteness = "record_completeness"
)

// Categories in display order, with their labels and the rule each applies.
var categoryInfo = []struct{ key, label, rule string }{
	{CatRevenue, "Revenue consistency", "Coefficient of variation of monthly revenue over up to 12 complete months (at least 3). 15% or less scores 100, 75% or more scores 0, linear between; months without revenue reduce the score in proportion."},
	{CatCashFlow, "Cash-flow stability", "Up to 60 points for the share of the last 6 complete months (at least 3) with operating cash flow of zero or more; up to 40 for runway: cash growing, or 6 months or more of cash at the recent outflow, scores 40; 3 months 20; 1 month 10."},
	{CatProfit, "Profitability", "Net margin over up to 12 complete months: 10% or more scores 100, -20% or less scores 0, linear between. Needs revenue."},
	{CatDebt, "Debt and liability exposure", "Up to 60 points for the current ratio (1.5 or more scores 60, 1.0 scores 35, below 1.0 in proportion) and up to 40 for total liabilities to equity (1.0 or less scores 40, 3.0 or more scores 0, linear between; negative equity scores 0)."},
	{CatReceivables, "Receivables and payment behaviour", "Share of amounts owed by customers that is more than 90 days overdue: 10% or less scores 100, 50% or more scores 0, linear between. No debtors with revenue recorded scores 100. Needs revenue."},
	{CatCompleteness, "Financial record completeness", "Up to 50 points for months of records (12 or more scores 50) and up to 50 for the share of bank statement lines in the last 90 days that are reconciled (95% or more scores 50)."},
}

// Model is a version of the health score's configuration.
type Model struct {
	Version     int            `json:"version" db:"version"`
	Weights     map[string]int `json:"weights" db:"weights"`
	Bands       []Band         `json:"bands" db:"bands"`
	MinCoverage int            `json:"min_coverage" db:"min_coverage"`
	Notes       string         `json:"notes" db:"notes"`
}

// Band maps a score to an internal classification. Bands are matched from the highest minimum.
type Band struct {
	Min   int    `json:"min"`
	Key   string `json:"key"`
	Label string `json:"label"`
}

// Validate checks that a model can be used: every category weighted, weights totalling 100,
// bands covering 0 to 100 with distinct minimums.
func (m *Model) Validate() map[string]string {
	errs := map[string]string{}
	total := 0
	for _, c := range categoryInfo {
		w, ok := m.Weights[c.key]
		if !ok {
			errs["weights"] = "give every category a weight (" + c.key + " is missing)"
			break
		}
		if w < 0 || w > 100 {
			errs["weights"] = "weights are whole numbers from 0 to 100"
		}
		total += w
	}
	if len(m.Weights) != len(categoryInfo) && errs["weights"] == "" {
		errs["weights"] = "only the six categories can be weighted"
	}
	if errs["weights"] == "" && total != 100 {
		errs["weights"] = fmt.Sprintf("weights add up to %d; they must add up to 100", total)
	}
	seen := map[int]bool{}
	hasZero := false
	for _, b := range m.Bands {
		if b.Min < 0 || b.Min > 100 || seen[b.Min] || b.Key == "" || b.Label == "" {
			errs["bands"] = "each band needs a key, a label and a distinct minimum from 0 to 100"
		}
		seen[b.Min] = true
		hasZero = hasZero || b.Min == 0
	}
	if !hasZero && errs["bands"] == "" {
		errs["bands"] = "one band must start at 0"
	}
	if m.MinCoverage < 1 || m.MinCoverage > 100 {
		errs["min_coverage"] = "from 1 to 100"
	}
	return errs
}

func (m *Model) classify(score int) Band {
	bands := append([]Band(nil), m.Bands...)
	sort.Slice(bands, func(i, j int) bool { return bands[i].Min > bands[j].Min })
	for _, b := range bands {
		if score >= b.Min {
			return b
		}
	}
	return Band{Key: "unclassified", Label: "Unclassified"}
}

// ParseModel reads the stored JSON columns.
func ParseModel(version int, weights, bands []byte, minCoverage int, notes string) (*Model, error) {
	m := &Model{Version: version, MinCoverage: minCoverage, Notes: notes}
	if err := json.Unmarshal(weights, &m.Weights); err != nil {
		return nil, err
	}
	if err := json.Unmarshal(bands, &m.Bands); err != nil {
		return nil, err
	}
	return m, nil
}

// CategoryScore is one category's result.
type CategoryScore struct {
	Key    string `json:"key"`
	Label  string `json:"label"`
	Weight int    `json:"weight"`
	// Score is 0 to 100, or null when the records cannot support it.
	Score    *int     `json:"score"`
	Status   string   `json:"status"` // scored | insufficient_data
	Evidence string   `json:"evidence"`
	Rule     string   `json:"rule"`
	Metrics  []string `json:"metrics"`
}

// Combine weights the scored categories. Categories without enough data are left out and the
// remaining weights are rescaled; if what is left carries less than the model's minimum
// coverage, there is no overall score rather than a misleading one.
func Combine(m *Model, cats []CategoryScore) (score *int, coverage int, band Band) {
	var sum, weights int64
	for i := range cats {
		cats[i].Weight = m.Weights[cats[i].Key]
		if cats[i].Score == nil {
			continue
		}
		sum += int64(cats[i].Weight) * int64(*cats[i].Score)
		weights += int64(cats[i].Weight)
	}
	coverage = int(weights)
	if weights == 0 || coverage < m.MinCoverage {
		return nil, coverage, Band{Key: "insufficient_data", Label: "Not enough records to assess"}
	}
	s := int((sum + weights/2) / weights)
	return &s, coverage, m.classify(s)
}

// ---- category rules ------------------------------------------------------------------------------
// Each takes figures in cents or basis points and returns a score from 0 to 100. They are pure
// functions so the rules can be tested and reproduced exactly.

func clamp(v, lo, hi int64) int64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// linear maps x from [x0, x1] onto [y0, y1], clamped, with integer rounding.
func linear(x, x0, x1, y0, y1 int64) int64 {
	if x0 == x1 {
		return y1
	}
	if x0 > x1 {
		x0, x1, y0, y1 = x1, x0, y1, y0
	}
	x = clamp(x, x0, x1)
	return y0 + roundDiv((x-x0)*(y1-y0), x1-x0)
}

// roundDiv divides by a positive b, rounding halves away from zero.
func roundDiv(a, b int64) int64 {
	if a < 0 {
		return -((-a + b/2) / b)
	}
	return (a + b/2) / b
}

// VariationBP is the coefficient of variation (population standard deviation over the mean) of
// monthly amounts, in basis points, computed exactly with integers. ok is false when the mean is
// zero or negative.
func VariationBP(months []int64) (bp int64, ok bool) {
	n := int64(len(months))
	if n == 0 {
		return 0, false
	}
	var sum int64
	for _, v := range months {
		sum += v
	}
	if sum <= 0 {
		return 0, false
	}
	// variance * n^2 = n * sum(x^2) - sum^2; stddev/mean = sqrt(n*sum(x^2) - sum^2) / sum.
	sq := new(big.Int)
	for _, v := range months {
		x := big.NewInt(v)
		sq.Add(sq, new(big.Int).Mul(x, x))
	}
	inner := new(big.Int).Mul(big.NewInt(n), sq)
	s := big.NewInt(sum)
	inner.Sub(inner, new(big.Int).Mul(s, s))
	if inner.Sign() < 0 {
		inner.SetInt64(0)
	}
	// Scale by 10^8 under the root so the result is in basis points: sqrt(inner * 10^8) / sum.
	inner.Mul(inner, big.NewInt(100_000_000))
	root := new(big.Int).Sqrt(inner)
	// Round root/sum to the nearest whole basis point: (2*root + sum) / (2*sum).
	num := new(big.Int).Add(new(big.Int).Lsh(root, 1), s)
	return new(big.Int).Quo(num, new(big.Int).Lsh(s, 1)).Int64(), true
}

// RevenueScore scores monthly revenue for consistency.
func RevenueScore(months []int64) int {
	cov, ok := VariationBP(months)
	if !ok {
		return 0
	}
	base := linear(cov, 1500, 7500, 100, 0)
	active := int64(0)
	for _, v := range months {
		if v > 0 {
			active++
		}
	}
	return int(base * active / int64(len(months)))
}

// CashFlowScore scores monthly operating cash flow and the runway at the recent outflow.
// runwayTenths is months of cash times ten, or -1 when cash is growing.
func CashFlowScore(operating []int64, runwayTenths int64) int {
	nonNeg := int64(0)
	for _, v := range operating {
		if v >= 0 {
			nonNeg++
		}
	}
	s := nonNeg * 60 / int64(len(operating))
	switch {
	case runwayTenths < 0 || runwayTenths >= 60:
		s += 40
	case runwayTenths >= 30:
		s += 20
	case runwayTenths >= 10:
		s += 10
	}
	return int(s)
}

// ProfitScore scores net margin in basis points.
func ProfitScore(netMarginBP int64) int { return int(linear(netMarginBP, -2000, 1000, 0, 100)) }

// DebtScore scores the current ratio and liabilities to equity, both in basis points. A nil
// current ratio means there are no current liabilities; a nil debt ratio means equity is zero.
func DebtScore(currentRatioBP *int64, debtToEquityBP *int64, equity int64) int {
	var s int64
	switch {
	case currentRatioBP == nil:
		s = 60
	case *currentRatioBP >= 10000:
		s = linear(*currentRatioBP, 10000, 15000, 35, 60)
	default:
		s = linear(*currentRatioBP, 0, 10000, 0, 35)
	}
	if equity > 0 && debtToEquityBP != nil {
		s += linear(*debtToEquityBP, 10000, 30000, 40, 0)
	}
	return int(s)
}

// ReceivablesScore scores the share of receivables more than 90 days overdue, in basis points.
func ReceivablesScore(over90BP int64) int { return int(linear(over90BP, 1000, 5000, 100, 0)) }

// CompletenessScore scores months of records and 90-day reconciliation coverage in basis points.
// A negative coverage means no statement lines were imported.
func CompletenessScore(months int, reconciledBP int64) int {
	s := clamp(int64(months)*50/12, 0, 50)
	if reconciledBP > 0 {
		s += linear(reconciledBP, 0, 9500, 0, 50)
	}
	return int(s)
}
