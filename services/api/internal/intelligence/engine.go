// Package intelligence is the Financial Intelligence Engine (ADR 0018). It turns the ledger and
// records a business already keeps into metrics, a configurable financial health assessment and
// a funding-readiness assessment.
//
// Every figure comes from the same deterministic report code as the statements (ADR 0003), in
// integer cents and basis points. Each metric says its period, source, method, assumptions, how
// complete the records behind it are and how far it is supported by bank records. Nothing here
// is self-declared, and manually entered figures are never described as verified. Missing
// figures are null with a reason, never zero.
package intelligence

import (
	"context"
	"fmt"
	"time"

	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
	"github.com/wedeliver01/business-os/services/api/internal/reports"
)

// Verification statuses, weakest first. BankConnected and IndependentlyVerified are defined so
// the vocabulary is stable, but nothing in the platform can earn them yet: there are no bank
// feeds and no external verification.
const (
	Unverified            = "unverified"
	UserSupplied          = "user_supplied"
	DocumentSupported     = "document_supported"
	TransactionMatched    = "transaction_matched"
	BankConnected         = "bank_connected"
	IndependentlyVerified = "independently_verified"
)

// MetricPeriod is the dates a figure covers.
type MetricPeriod struct {
	From web.Date `json:"from"`
	To   web.Date `json:"to"`
}

// Completeness is how much of the period has records behind the figure.
type Completeness struct {
	Percent int    `json:"percent"`
	Note    string `json:"note"`
}

// FinancialMetric is one figure with everything needed to judge it.
type FinancialMetric struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	// Unit: cents, bp (a ratio or percentage in basis points), days, months_tenths or count.
	Unit string `json:"unit"`
	// Value is null when the records cannot support it; Missing says why.
	Value        *int64         `json:"value"`
	Missing      string         `json:"missing,omitempty"`
	MetricPeriod MetricPeriod   `json:"period"`
	Source       string         `json:"source"`
	Methodology  string         `json:"methodology"`
	Assumptions  []string       `json:"assumptions"`
	Completeness Completeness   `json:"completeness"`
	Verification string         `json:"verification"`
	UpdatedAt    time.Time      `json:"updated_at"`
	Drill        *reports.Drill `json:"drill,omitempty"`
}

// MetricGroup is a set of related metrics.
type MetricGroup struct {
	Key     string            `json:"key"`
	Label   string            `json:"label"`
	Metrics []FinancialMetric `json:"metrics"`
}

// FinancialMonth is one complete month's figures, for trends.
type FinancialMonth struct {
	Month             web.Date `json:"month"`
	Revenue           int64    `json:"revenue_cents"`
	NetProfit         int64    `json:"net_profit_cents"`
	OperatingCash     int64    `json:"operating_cash_cents"`
	NetCash           int64    `json:"net_cash_movement_cents"`
	OperatingExpenses int64    `json:"operating_expenses_cents"`
	HasRecords        bool     `json:"has_records"`
	HasBank           bool     `json:"has_bank_movements"`
}

// DataQuality describes the records every figure rests on.
type DataQuality struct {
	FirstRecord      *web.Date `json:"first_record"`
	MonthsOfRecords  int       `json:"months_of_records"`
	ActiveMonths     int       `json:"active_months"` // of the last 12 complete months (or fewer, for a newer business)
	WindowMonths     int       `json:"window_months"`
	CompletenessPct  int       `json:"completeness_percent"`
	ReconciledBP     *int64    `json:"reconciled_90_days_bp"` // null when no statement lines were imported
	StatementLines90 int64     `json:"statement_lines_90_days"`
	Verification     string    `json:"verification"`
	BankFeeds        string    `json:"bank_feeds"` // not_available: statements are imported, not fed
	Notes            []string  `json:"notes"`
}

// bankEvidence is how much of the cash recorded in a window is matched to imported statements.
type bankEvidence struct {
	Total, Matched, Lines int64
}

func (b bankEvidence) status() (string, string) {
	switch {
	case b.Total == 0:
		return Unverified, "No bank movements are recorded for this period."
	case b.Matched*10000 >= b.Total*9500:
		return TransactionMatched, "95% or more of the cash moved in this period is matched to imported bank statement lines."
	case b.Lines > 0:
		r, _ := money.Ratio(b.Matched, b.Total)
		return DocumentSupported, fmt.Sprintf("Bank statements are imported for this period; %s of the cash moved is matched to them.", pctString(r))
	}
	return UserSupplied, "Entered in the platform without bank statements to support it."
}

func bankEvidenceFor(ctx context.Context, q database.Querier, from, to time.Time) (bankEvidence, error) {
	var b bankEvidence
	err := q.QueryRow(ctx, `SELECT
		coalesce(sum(abs(l.debit_cents - l.credit_cents)), 0),
		coalesce(sum(abs(l.debit_cents - l.credit_cents)) FILTER (WHERE EXISTS (
		  SELECT 1 FROM reconciliation_matches m WHERE m.journal_line_id = l.id AND m.unmatched_at IS NULL)), 0),
		(SELECT count(*) FROM bank_transactions t WHERE t.status <> 'excluded' AND t.txn_date BETWEEN $1 AND $2)
		FROM journal_lines l JOIN accounts a ON a.id = l.account_id JOIN journal_entries e ON e.id = l.journal_entry_id
		WHERE a.subtype = 'bank' AND e.entry_date BETWEEN $1 AND $2`, from, to).Scan(&b.Total, &b.Matched, &b.Lines)
	return b, err
}

func pctString(bp int64) string { return fmt.Sprintf("%d.%d%%", bp/100, (bp%100)/10) }

// facts are the figures gathered once per request and shared by metrics, health and readiness.
type facts struct {
	asOf        time.Time
	generated   time.Time
	months      []FinancialMonth // complete months in the window, oldest first
	window      MetricPeriod     // the complete months considered
	first       *time.Time
	historyMths int
	ttm         *reports.ProfitAndLoss
	bs          *reports.BalanceSheet
	cf3         *reports.CashFlow // last three complete months
	cfTTM       *reports.CashFlow
	ar, ap      *reports.Ageing
	bankTTM     bankEvidence
	bank90      bankEvidence
	topCustomer *int64 // basis points of invoiced sales to the largest customer
	top3        *int64
	customers   int64
	daysCollect *int64
	daysPay     *int64
	debtService int64 // interest paid plus loan repayments in the window
	borrowings  int64
}

// gather reads everything the engine needs, as of a date. The window is the complete months
// before the month of asOf, up to 12, starting no earlier than the first recorded month.
func gather(ctx context.Context, q database.Querier, asOf time.Time) (*facts, error) {
	f := &facts{asOf: asOf, generated: time.Now().UTC()}
	if err := q.QueryRow(ctx, `SELECT min(entry_date) FROM journal_entries WHERE source_type <> 'opening_balance' AND entry_date <= $1`, asOf).Scan(&f.first); err != nil {
		return nil, err
	}
	monthStart := time.Date(asOf.Year(), asOf.Month(), 1, 0, 0, 0, 0, time.UTC)
	windowEnd := monthStart.AddDate(0, 0, -1)
	n := 12
	if f.first != nil {
		firstMonth := time.Date(f.first.Year(), f.first.Month(), 1, 0, 0, 0, 0, time.UTC)
		f.historyMths = (monthStart.Year()-firstMonth.Year())*12 + int(monthStart.Month()-firstMonth.Month())
		if f.historyMths < n {
			n = f.historyMths
		}
	} else {
		n = 0
	}
	windowStart := monthStart.AddDate(0, -n, 0)
	f.window = MetricPeriod{From: web.D(windowStart), To: web.D(windowEnd)}
	if n == 0 {
		f.window.From = web.D(monthStart)
	}

	// Monthly figures come from the same statements a person can open, month by month.
	active, err := monthSet(ctx, q, `SELECT DISTINCT to_char(entry_date, 'YYYY-MM') FROM journal_entries
		WHERE source_type <> 'opening_balance' AND entry_date BETWEEN $1 AND $2`, windowStart, windowEnd)
	if err != nil {
		return nil, err
	}
	banked, err := monthSet(ctx, q, `SELECT DISTINCT to_char(e.entry_date, 'YYYY-MM') FROM journal_lines l
		JOIN accounts a ON a.id = l.account_id JOIN journal_entries e ON e.id = l.journal_entry_id
		WHERE a.subtype = 'bank' AND e.source_type <> 'opening_balance' AND e.entry_date BETWEEN $1 AND $2`, windowStart, windowEnd)
	if err != nil {
		return nil, err
	}
	for i := 0; i < n; i++ {
		from := windowStart.AddDate(0, i, 0)
		to := from.AddDate(0, 1, -1)
		pl, err := reports.ProfitAndLossFor(ctx, q, from, to, reports.Dims{})
		if err != nil {
			return nil, err
		}
		cf, err := reports.CashFlowFor(ctx, q, from, to)
		if err != nil {
			return nil, err
		}
		f.months = append(f.months, FinancialMonth{Month: web.D(from), Revenue: pl.Revenue.TotalCents, NetProfit: pl.NetProfit,
			OperatingCash: cf.Operating.TotalCents, NetCash: cf.NetChange, OperatingExpenses: pl.OperatingExpenses.TotalCents, HasRecords: active[from.Format("2006-01")], HasBank: banked[from.Format("2006-01")]})
	}

	from := windowStart
	if n == 0 {
		from = monthStart
	}
	if f.ttm, err = reports.ProfitAndLossFor(ctx, q, from, windowEnd, reports.Dims{}); err != nil {
		return nil, err
	}
	if f.cfTTM, err = reports.CashFlowFor(ctx, q, from, windowEnd); err != nil {
		return nil, err
	}
	if f.cf3, err = reports.CashFlowFor(ctx, q, monthStart.AddDate(0, -3, 0), windowEnd); err != nil {
		return nil, err
	}
	if f.bs, err = reports.BalanceSheetAsOf(ctx, q, asOf); err != nil {
		return nil, err
	}
	if f.ar, err = reports.AgeingAsOf(ctx, q, "receivables", asOf); err != nil {
		return nil, err
	}
	if f.ap, err = reports.AgeingAsOf(ctx, q, "payables", asOf); err != nil {
		return nil, err
	}
	if f.bankTTM, err = bankEvidenceFor(ctx, q, from, windowEnd); err != nil {
		return nil, err
	}
	if f.bank90, err = bankEvidenceFor(ctx, q, asOf.AddDate(0, 0, -89), asOf); err != nil {
		return nil, err
	}
	// The 90-day reconciliation share uses statement lines, as the readiness check does.
	var lines90, rec90 int64
	if err := q.QueryRow(ctx, `SELECT count(*) FILTER (WHERE status <> 'excluded'), count(*) FILTER (WHERE status = 'reconciled')
		FROM bank_transactions WHERE txn_date > $1::date - 90 AND txn_date <= $1`, asOf).Scan(&lines90, &rec90); err != nil {
		return nil, err
	}
	f.bank90.Lines = lines90
	if lines90 > 0 {
		f.bank90.Matched, f.bank90.Total = rec90, lines90
	}

	// Concentration: invoiced sales before VAT by customer, voids excluded.
	var total, top int64
	var top3 int64
	if err := q.QueryRow(ctx, `WITH s AS (SELECT customer_id, sum(subtotal_cents) AS amt FROM invoices
		WHERE status NOT IN ('draft','void') AND issue_date BETWEEN $1 AND $2 GROUP BY customer_id)
		SELECT coalesce(sum(amt),0), coalesce(max(amt),0), coalesce((SELECT sum(amt) FROM (SELECT amt FROM s ORDER BY amt DESC LIMIT 3) t),0), count(*) FROM s`,
		from, windowEnd).Scan(&total, &top, &top3, &f.customers); err != nil {
		return nil, err
	}
	if total > 0 {
		r, _ := money.Ratio(top, total)
		r3, _ := money.Ratio(top3, total)
		f.topCustomer, f.top3 = &r, &r3
	}
	// Payment behaviour: days from document date to the payment that settled it.
	var collect, pay *float64
	if err := q.QueryRow(ctx, `
		SELECT (SELECT round(avg(d)) FROM (SELECT max(p.payment_date) - i.issue_date AS d FROM invoices i
		          JOIN payment_allocations pa ON pa.invoice_id = i.id JOIN payments p ON p.id = pa.payment_id AND p.status = 'posted'
		          WHERE i.status = 'paid' AND i.issue_date BETWEEN $1 AND $2 GROUP BY i.id, i.issue_date) x),
		       (SELECT round(avg(d)) FROM (SELECT max(p.payment_date) - b.bill_date AS d FROM bills b
		          JOIN payment_allocations pa ON pa.bill_id = b.id JOIN payments p ON p.id = pa.payment_id AND p.status = 'posted'
		          WHERE b.status = 'paid' AND b.bill_date BETWEEN $1 AND $2 GROUP BY b.id, b.bill_date) y)`, from, windowEnd).Scan(&collect, &pay); err != nil {
		return nil, err
	}
	if collect != nil {
		v := int64(*collect)
		f.daysCollect = &v
	}
	if pay != nil {
		v := int64(*pay)
		f.daysPay = &v
	}
	// Debt: borrowings are the long-term liability accounts (loans, shareholder loans, asset
	// finance); debt service is interest plus cash paid to reduce them.
	if err := q.QueryRow(ctx, `SELECT coalesce(sum(l.credit_cents - l.debit_cents), 0) FROM journal_lines l
		JOIN accounts a ON a.id = l.account_id JOIN journal_entries e ON e.id = l.journal_entry_id
		WHERE a.subtype = 'long_term_liability' AND e.entry_date <= $1`, asOf).Scan(&f.borrowings); err != nil {
		return nil, err
	}
	var interest int64
	for _, l := range f.ttm.OtherExpenses.Lines {
		interest += l.AmountCents
	}
	var repaid int64
	if err := q.QueryRow(ctx, `WITH cash_entries AS (SELECT DISTINCT l.journal_entry_id FROM journal_lines l JOIN accounts a ON a.id = l.account_id
		  JOIN journal_entries e ON e.id = l.journal_entry_id WHERE a.subtype = 'bank' AND e.entry_date BETWEEN $1 AND $2)
		SELECT coalesce(sum(l.debit_cents), 0) FROM journal_lines l JOIN accounts a ON a.id = l.account_id
		WHERE l.journal_entry_id IN (SELECT journal_entry_id FROM cash_entries) AND a.subtype = 'long_term_liability'`,
		from, windowEnd).Scan(&repaid); err != nil {
		return nil, err
	}
	f.debtService = interest + repaid
	return f, nil
}

func monthSet(ctx context.Context, q database.Querier, sql string, from, to time.Time) (map[string]bool, error) {
	out := map[string]bool{}
	rows, err := q.Query(ctx, sql, from, to)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var m string
		if err := rows.Scan(&m); err != nil {
			return nil, err
		}
		out[m] = true
	}
	return out, rows.Err()
}

func (f *facts) activeMonths() int {
	c := 0
	for _, m := range f.months {
		if m.HasRecords {
			c++
		}
	}
	return c
}

func (f *facts) completeness() Completeness {
	n := len(f.months)
	if n == 0 {
		return Completeness{Percent: 0, Note: "No complete month of records yet."}
	}
	a := f.activeMonths()
	note := fmt.Sprintf("%d of %d complete months have transactions recorded.", a, n)
	if n < 12 {
		note += fmt.Sprintf(" Records start in %s, so fewer than 12 months are available.", f.first.Format("January 2006"))
	}
	return Completeness{Percent: a * 100 / n, Note: note}
}

func (f *facts) dataQuality() DataQuality {
	dq := DataQuality{MonthsOfRecords: f.historyMths, ActiveMonths: f.activeMonths(), WindowMonths: len(f.months), BankFeeds: "not_available",
		StatementLines90: f.bank90.Lines, Notes: []string{}}
	if f.first != nil {
		d := web.D(*f.first)
		dq.FirstRecord = &d
	}
	dq.CompletenessPct = f.completeness().Percent
	if f.bank90.Lines > 0 {
		r, _ := money.Ratio(f.bank90.Matched, f.bank90.Total)
		dq.ReconciledBP = &r
	}
	var note string
	dq.Verification, note = f.bankTTM.status()
	dq.Notes = append(dq.Notes, note,
		"Bank feeds are not available yet: statements are imported by the business, so nothing is marked as bank connected.",
		"Nothing has been checked by an independent party, so nothing is marked as independently verified.")
	return dq
}

// ---- metrics --------------------------------------------------------------------------------------

func (f *facts) metric(key, label, unit string, v *int64, missing string, period MetricPeriod, source, method string, verification string, assumptions ...string) FinancialMetric {
	if assumptions == nil {
		assumptions = []string{}
	}
	m := FinancialMetric{Key: key, Label: label, Unit: unit, Value: v, MetricPeriod: period, Source: source, Methodology: method, Assumptions: assumptions,
		Completeness: f.completeness(), Verification: verification, UpdatedAt: f.generated}
	if v == nil {
		m.Missing = missing
		m.Verification = Unverified
	}
	return m
}

func ptr(v int64) *int64 { return &v }

// Groups computes every metric.
func (f *facts) groups() []MetricGroup {
	ttm := f.window
	last := len(f.months) - 1
	cashVer, _ := f.bankTTM.status()
	noMonths := "No complete month of records yet."
	revVerification := UserSupplied
	if cashVer == TransactionMatched || cashVer == DocumentSupported {
		revVerification = cashVer
	}
	const plSource = "Income statement from posted journal lines (revenue, cost of sales, expenses)"
	const accrual = "Accrual basis: revenue is counted when invoiced, not when collected."

	rev := MetricGroup{Key: "revenue", Label: "Revenue"}
	if last >= 0 {
		m := f.months[last]
		rev.Metrics = append(rev.Metrics, f.metric("monthly_revenue", "Revenue, last complete month", "cents", ptr(m.Revenue), "",
			MetricPeriod{m.Month, web.D(m.Month.AddDate(0, 1, -1))}, plSource, "Sum of revenue accounts for the month, before VAT.", revVerification, accrual))
	} else {
		rev.Metrics = append(rev.Metrics, f.metric("monthly_revenue", "Revenue, last complete month", "cents", nil, noMonths, ttm, plSource, "", "", accrual))
	}
	var q3 *int64
	missingQ := "Fewer than three complete months of records."
	if len(f.months) >= 3 {
		var s int64
		for _, m := range f.months[len(f.months)-3:] {
			s += m.Revenue
		}
		q3 = &s
	}
	q3From := ttm.From
	if len(f.months) >= 3 {
		q3From = f.months[len(f.months)-3].Month
	}
	rev.Metrics = append(rev.Metrics, f.metric("quarterly_revenue", "Revenue, last three complete months", "cents", q3, missingQ,
		MetricPeriod{q3From, ttm.To}, plSource, "Sum of revenue accounts for the three months, before VAT.", revVerification, accrual))
	var annual *int64
	if len(f.months) > 0 {
		annual = ptr(f.ttm.Revenue.TotalCents)
	}
	annualAssume := []string{accrual}
	if len(f.months) > 0 && len(f.months) < 12 {
		annualAssume = append(annualAssume, fmt.Sprintf("Covers %d months, not a full year; not annualised.", len(f.months)))
	}
	rev.Metrics = append(rev.Metrics, f.metric("annual_revenue", "Revenue, last 12 complete months", "cents", annual, noMonths, ttm, plSource,
		"Sum of revenue accounts over the window, before VAT.", revVerification, annualAssume...))
	var growth *int64
	growthMissing := "Needs six complete months: the last three compared with the three before."
	if len(f.months) >= 6 {
		var recent, prior int64
		for _, m := range f.months[len(f.months)-3:] {
			recent += m.Revenue
		}
		for _, m := range f.months[len(f.months)-6 : len(f.months)-3] {
			prior += m.Revenue
		}
		if r, ok := money.Ratio(recent-prior, prior); ok && prior > 0 {
			growth = &r
		} else {
			growthMissing = "No revenue in the three months before, so growth cannot be expressed as a percentage."
		}
	}
	rev.Metrics = append(rev.Metrics, f.metric("revenue_growth", "Revenue growth", "bp", growth, growthMissing, ttm, plSource,
		"Revenue for the last three complete months against the three months before, as a percentage change.", revVerification, accrual))
	var vol *int64
	volMissing := "Needs at least three complete months with revenue."
	if len(f.months) >= 3 {
		vals := make([]int64, len(f.months))
		for i, m := range f.months {
			vals[i] = m.Revenue
		}
		if v, ok := VariationBP(vals); ok {
			vol = &v
		}
	}
	rev.Metrics = append(rev.Metrics, f.metric("revenue_volatility", "Revenue volatility", "bp", vol, volMissing, ttm, plSource,
		"Standard deviation of monthly revenue divided by its average (coefficient of variation). Lower is steadier.", revVerification))
	rev.Metrics = append(rev.Metrics, f.metric("revenue_concentration", "Largest customer's share of sales", "bp", f.topCustomer,
		"No invoices issued in the window, so sales cannot be split by customer.", ttm, "Issued invoices, before VAT, by customer",
		"Invoiced sales to the largest customer divided by all invoiced sales. Sales recorded without an invoice are not included.", UserSupplied,
		fmt.Sprintf("%d customers invoiced in the window.", f.customers)))

	pl := MetricGroup{Key: "profitability", Label: "Profitability"}
	plMetric := func(key, label string, v int64, method string) FinancialMetric {
		var val *int64
		if len(f.months) > 0 {
			val = &v
		}
		return f.metric(key, label, "cents", val, noMonths, ttm, plSource, method, revVerification, accrual)
	}
	pl.Metrics = append(pl.Metrics,
		plMetric("gross_profit", "Gross profit", f.ttm.GrossProfit, "Revenue less cost of sales over the window."),
		f.metric("gross_margin", "Gross profit margin", "bp", f.ttm.GrossMarginBP, "No revenue in the window.", ttm, plSource, "Gross profit divided by revenue.", revVerification, accrual),
		plMetric("operating_profit", "Operating profit", f.ttm.OperatingProfit, "Gross profit less operating expenses, including depreciation."),
		plMetric("net_profit", "Net profit", f.ttm.NetProfit, "Operating profit plus other income, less finance and other costs and income tax."),
		f.metric("net_margin", "Net profit margin", "bp", f.ttm.NetMarginBP, "No revenue in the window.", ttm, plSource, "Net profit divided by revenue.", revVerification, accrual),
	)

	cf := MetricGroup{Key: "cash_flow", Label: "Cash flow"}
	const cfSource = "Cash flow statement (direct method) from entries that move a bank account"
	var opcf, netMove *int64
	if len(f.months) > 0 {
		opcf = ptr(f.cfTTM.Operating.TotalCents)
	}
	if last >= 0 {
		netMove = ptr(f.months[last].NetCash)
	}
	cf.Metrics = append(cf.Metrics,
		f.metric("operating_cash_flow", "Operating cash flow", "cents", opcf, noMonths, ttm, cfSource,
			"Cash received from customers and other operating receipts, less cash paid to suppliers, staff and for expenses.", cashVer),
		f.metric("net_cash_movement", "Net cash movement, last complete month", "cents", netMove, noMonths, MetricPeriod{f.windowMonthStart(last), ttm.To}, cfSource,
			"Closing bank balance less opening bank balance for the month.", cashVer))
	// Runway: cash at the recent operating and investing outflow, as in the readiness check.
	burn := -(f.cf3.Operating.TotalCents + f.cf3.Investing.TotalCents) / 3
	var runway *int64
	runwayMissing := ""
	switch {
	case f.cf3.CashInCents == 0 && f.cf3.CashOutCents == 0:
		runwayMissing = "No bank movements in the last three months, so there is no reliable outflow to measure against."
	case burn <= 0:
		runwayMissing = "Cash grew over the last three months, so there is no outflow to run out at."
	default:
		runway = ptr(money.MulDiv(f.cf3.ClosingCash, 10, burn))
	}
	cf.Metrics = append(cf.Metrics, f.metric("cash_runway", "Cash runway", "months_tenths", runway, runwayMissing,
		MetricPeriod{web.D(f.cf3.From.Time), ttm.To}, cfSource, "Bank balance divided by the average monthly operating and investing outflow over the last three complete months. Financing is excluded.", cashVer,
		"Assumes the recent outflow continues; loans received are not counted as income."))
	var cfVol *int64
	if len(f.months) >= 3 {
		vals := make([]int64, len(f.months))
		for i, m := range f.months {
			vals[i] = m.OperatingCash
		}
		if v, ok := VariationBP(vals); ok {
			cfVol = &v
		}
	}
	cf.Metrics = append(cf.Metrics, f.metric("cash_flow_volatility", "Operating cash-flow volatility", "bp", cfVol,
		"Needs at least three complete months with positive operating cash flow on average.", ttm, cfSource,
		"Standard deviation of monthly operating cash flow divided by its average.", cashVer))
	var need *int64
	needMissing := "Cash is not running down: the last three months' operating and investing flows were positive."
	if burn > 0 {
		need = ptr(burn * 3)
		needMissing = ""
	}
	cf.Metrics = append(cf.Metrics, f.metric("forecast_cash_requirement", "Cash needed for the next three months", "cents", need, needMissing,
		MetricPeriod{web.D(f.cf3.From.Time), ttm.To}, cfSource, "Three times the average monthly operating and investing outflow of the last three complete months. Open the Forecasting page for a dated forecast from documents and commitments.", cashVer,
		"A simple projection, not a forecast: it ignores invoices due and planned spending."))

	liq := MetricGroup{Key: "liquidity", Label: "Liquidity"}
	asOf := MetricPeriod{From: web.D(f.asOf), To: web.D(f.asOf)}
	const bsSource = "Balance sheet from all posted journal lines to the date"
	bsVer := UserSupplied
	liq.Metrics = append(liq.Metrics,
		f.metric("current_assets", "Current assets", "cents", ptr(f.bs.CurrentAssets.TotalCents), "", asOf, bsSource, "Bank, receivables, inventory and other current assets.", bsVer),
		f.metric("current_liabilities", "Current liabilities", "cents", ptr(f.bs.CurrentLiabilities.TotalCents), "", asOf, bsSource, "Payables, tax and other liabilities due within a year.", bsVer),
		f.metric("current_ratio", "Current ratio", "bp", f.bs.CurrentRatioBP, "No current liabilities are recorded.", asOf, bsSource, "Current assets divided by current liabilities.", bsVer),
		f.metric("working_capital", "Working capital", "cents", ptr(f.bs.CurrentAssets.TotalCents-f.bs.CurrentLiabilities.TotalCents), "", asOf, bsSource, "Current assets less current liabilities.", bsVer),
		f.metric("receivables_outstanding", "Owed by customers", "cents", ptr(f.ar.Totals.Total), "", asOf, "Open invoices less payments allocated to them", "Total outstanding on issued invoices.", UserSupplied),
		f.metric("receivables_over_90", "Owed by customers, over 90 days", "cents", ptr(f.ar.Totals.D90Plus), "", asOf, "Aged receivables", "Outstanding on invoices more than 90 days past their due date.", UserSupplied),
		f.metric("payables_outstanding", "Owed to suppliers", "cents", ptr(f.ap.Totals.Total), "", asOf, "Open bills less payments allocated to them", "Total outstanding on posted bills.", UserSupplied),
		f.metric("payables_over_90", "Owed to suppliers, over 90 days", "cents", ptr(f.ap.Totals.D90Plus), "", asOf, "Aged payables", "Outstanding on bills more than 90 days past their due date.", UserSupplied),
	)

	debt := MetricGroup{Key: "debt", Label: "Debt and commitments"}
	var dscr *int64
	dscrMissing := "No interest or loan repayments are recorded in the window."
	if f.debtService > 0 && len(f.months) > 0 {
		r, _ := money.Ratio(f.cfTTM.Operating.TotalCents, f.debtService)
		dscr = &r
	}
	debt.Metrics = append(debt.Metrics,
		f.metric("recorded_debt", "Recorded borrowings", "cents", ptr(f.borrowings), "", asOf, bsSource,
			"Balances on long-term liability accounts: loans, shareholder loans and asset finance.", UserSupplied,
			"Only borrowings recorded in the books are included; confirm loan balances against lender statements.",
			"Short-term facilities recorded as current liabilities, such as credit cards and overdrafts, are not included."),
		f.metric("total_liabilities", "Total liabilities", "cents", ptr(f.bs.TotalLiabilities), "", asOf, bsSource, "All liabilities on the balance sheet.", UserSupplied),
		f.metric("debt_to_equity", "Liabilities to equity", "bp", f.bs.DebtToEquityBP, "Equity is zero, so the ratio cannot be calculated.", asOf, bsSource,
			"Total liabilities divided by equity. A negative value means liabilities exceed assets.", UserSupplied),
		f.metric("debt_service_coverage", "Debt service coverage", "bp", dscr, dscrMissing, ttm, cfSource+" and income statement",
			"Operating cash flow divided by interest expense plus cash repaid on borrowings over the window.", cashVer),
	)

	perf := MetricGroup{Key: "performance", Label: "Business performance"}
	perf.Metrics = append(perf.Metrics,
		f.metric("customer_concentration_top3", "Top three customers' share of sales", "bp", f.top3, "No invoices issued in the window.", ttm,
			"Issued invoices, before VAT, by customer", "Invoiced sales to the three largest customers divided by all invoiced sales.", UserSupplied),
		f.metric("days_to_collect", "Average days to collect", "days", f.daysCollect, "No invoice in the window has been paid in full.", ttm,
			"Paid invoices and the payments allocated to them", "Average days from invoice date to the payment that settled it, for invoices paid in full.", UserSupplied),
		f.metric("days_to_pay", "Average days to pay suppliers", "days", f.daysPay, "No bill in the window has been paid in full.", ttm,
			"Paid bills and the payments allocated to them", "Average days from bill date to the payment that settled it, for bills paid in full.", UserSupplied),
	)
	var opex, opexTrend *int64
	opexMissing := "Needs six complete months: the last three compared with the three before."
	if len(f.months) > 0 {
		opex = ptr(f.ttm.OperatingExpenses.TotalCents)
	}
	if len(f.months) >= 6 {
		var recent, prior int64
		for _, m := range f.months[len(f.months)-3:] {
			recent += m.OperatingExpenses
		}
		for _, m := range f.months[len(f.months)-6 : len(f.months)-3] {
			prior += m.OperatingExpenses
		}
		if r, ok := money.Ratio(recent-prior, prior); ok && prior > 0 {
			opexTrend = &r
		} else {
			opexMissing = "No operating expenses in the three months before."
		}
	}
	perf.Metrics = append(perf.Metrics,
		f.metric("operating_expenses", "Operating expenses", "cents", opex, noMonths, ttm, plSource,
			"Operating expense and depreciation accounts over the window.", revVerification),
		f.metric("operating_expense_trend", "Operating expense trend", "bp", opexTrend, opexMissing, ttm, plSource,
			"Operating expenses for the last three complete months against the three months before, as a percentage change.", revVerification))
	return []MetricGroup{rev, pl, cf, liq, debt, perf}
}

func (f *facts) windowMonthStart(i int) web.Date {
	if i < 0 || i >= len(f.months) {
		return f.window.From
	}
	return f.months[i].Month
}
