// Package reports derives every financial figure from posted journal lines at read time. No
// report keeps its own totals, so a report can never disagree with the ledger. Each figure
// carries a Drill descriptor that names the ledger query (or document list) that produces it.
package reports

import (
	"context"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct{ db *database.DB }

func NewHandler(db *database.DB) *Handler { return &Handler{db: db} }

func (h *Handler) Routes(r chi.Router) {
	rep := authz.Require(authz.ReportsView)
	r.With(rep).Get("/reports/trial-balance", h.trialBalance)
	r.With(rep).Get("/reports/profit-and-loss", h.profitAndLoss)
	r.With(rep).Get("/reports/balance-sheet", h.balanceSheet)
	r.With(rep).Get("/reports/cash-flow", h.cashFlow)
	r.With(rep).Get("/reports/vat", h.vat)
	r.With(rep).Get("/reports/aged-receivables", h.agedReceivables)
	r.With(rep).Get("/reports/aged-payables", h.agedPayables)
	r.With(rep).Get("/reports/profitability", h.profitability)
	r.With(rep).Get("/reports/break-even", h.breakEven)
	r.With(rep).Get("/reports/snapshots", h.listSnapshots)
	r.With(rep).Post("/reports/snapshots", h.createSnapshot)
	r.With(rep).Get("/reports/snapshots/{id}", h.getSnapshot)
	r.With(authz.Require(authz.DashboardView)).Get("/dashboard", h.dashboard)
}

// Drill tells a client how to open the detail behind a figure. Kind is ledger, invoices, bills,
// bank_transactions or a report name; Params are that view's query parameters.
type Drill struct {
	Kind   string            `json:"kind"`
	Params map[string]string `json:"params"`
}

func drill(kind string, kv ...string) *Drill {
	d := &Drill{Kind: kind, Params: map[string]string{}}
	for i := 0; i+1 < len(kv); i += 2 {
		if kv[i+1] != "" {
			d.Params[kv[i]] = kv[i+1]
		}
	}
	return d
}

func ds(t time.Time) string { return t.Format("2006-01-02") }

var epoch = time.Date(1900, 1, 1, 0, 0, 0, 0, time.UTC)

// Dims narrows a report to journal lines tagged with these dimensions.
type Dims struct {
	ProjectID    *uuid.UUID
	JobID        *uuid.UUID
	CostCentreID *uuid.UUID
	CustomerID   *uuid.UUID
}

func (d Dims) params() []string {
	s := func(u *uuid.UUID) string {
		if u == nil {
			return ""
		}
		return u.String()
	}
	return []string{"project_id", s(d.ProjectID), "job_id", s(d.JobID), "cost_centre_id", s(d.CostCentreID), "customer_id", s(d.CustomerID)}
}

func (d Dims) filters() map[string]string {
	out := map[string]string{}
	p := d.params()
	for i := 0; i < len(p); i += 2 {
		if p[i+1] != "" {
			out[p[i]] = p[i+1]
		}
	}
	return out
}

func readDims(r *http.Request) (Dims, error) {
	var d Dims
	var err error
	for name, dst := range map[string]**uuid.UUID{"project_id": &d.ProjectID, "job_id": &d.JobID, "cost_centre_id": &d.CostCentreID, "customer_id": &d.CustomerID} {
		if *dst, err = web.QUUID(r, name); err != nil {
			return d, err
		}
	}
	return d, nil
}

// readRange reads from/to; the default is the current month to date.
func readRange(r *http.Request) (time.Time, time.Time, error) {
	today := web.Today()
	from, err := web.QDate(r, "from", time.Date(today.Year(), today.Month(), 1, 0, 0, 0, 0, time.UTC))
	if err != nil {
		return from, from, err
	}
	to, err := web.QDate(r, "to", today)
	if err != nil {
		return from, to, err
	}
	if to.Before(from) {
		return from, to, httpx.Invalid(map[string]string{"to": "must not be before from"})
	}
	if to.Sub(from) > 366*5*24*time.Hour {
		return from, to, httpx.Invalid(map[string]string{"from": "the range is limited to five years"})
	}
	return from, to, nil
}

// AccountAmount is one account's debits and credits over a range.
type AccountAmount struct {
	ID               uuid.UUID `json:"account_id" db:"id"`
	Code             string    `json:"code" db:"code"`
	Name             string    `json:"name" db:"name"`
	Type             string    `json:"type" db:"type"`
	Subtype          string    `json:"subtype" db:"subtype"`
	SystemKey        *string   `json:"-" db:"system_key"`
	CostBehaviour    *string   `json:"-" db:"cost_behaviour"`
	CashFlowCategory *string   `json:"-" db:"cash_flow_category"`
	Debit            int64     `json:"debit_cents" db:"debit_cents"`
	Credit           int64     `json:"credit_cents" db:"credit_cents"`
}

// Natural is the balance in the account's normal direction (debit for assets and expenses).
func (a AccountAmount) Natural() int64 {
	if ledger.DebitNormal(a.Type) {
		return a.Debit - a.Credit
	}
	return a.Credit - a.Debit
}

// movements sums each account's lines dated from..to, narrowed by dims.
func movements(ctx context.Context, q database.Querier, from, to time.Time, d Dims) ([]AccountAmount, error) {
	return database.Collect[AccountAmount](q.Query(ctx, `
		SELECT a.id, a.code, a.name, a.type, a.subtype, a.system_key, a.cost_behaviour, a.cash_flow_category,
		       coalesce(sum(x.debit_cents), 0)::bigint AS debit_cents, coalesce(sum(x.credit_cents), 0)::bigint AS credit_cents
		FROM accounts a
		LEFT JOIN (SELECT l.account_id, l.debit_cents, l.credit_cents FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
		           WHERE e.entry_date BETWEEN $1 AND $2
		             AND ($3::uuid IS NULL OR l.project_id = $3) AND ($4::uuid IS NULL OR l.job_id = $4)
		             AND ($5::uuid IS NULL OR l.cost_centre_id = $5) AND ($6::uuid IS NULL OR l.customer_id = $6)) x ON x.account_id = a.id
		GROUP BY a.id ORDER BY a.code`, from, to, d.ProjectID, d.JobID, d.CostCentreID, d.CustomerID))
}

// ---- trial balance ---------------------------------------------------------------------------

type TBLine struct {
	AccountAmount
	BalanceDebit  int64  `json:"balance_debit_cents"`
	BalanceCredit int64  `json:"balance_credit_cents"`
	Drill         *Drill `json:"drill"`
}

type TrialBalance struct {
	AsOf        web.Date `json:"as_of"`
	Lines       []TBLine `json:"lines"`
	TotalDebit  int64    `json:"total_debit_cents"`
	TotalCredit int64    `json:"total_credit_cents"`
	Balanced    bool     `json:"balanced"`
}

func TrialBalanceAsOf(ctx context.Context, q database.Querier, asOf time.Time) (*TrialBalance, error) {
	rows, err := movements(ctx, q, epoch, asOf, Dims{})
	if err != nil {
		return nil, err
	}
	tb := &TrialBalance{AsOf: web.D(asOf), Lines: []TBLine{}}
	for _, a := range rows {
		if a.Debit == 0 && a.Credit == 0 {
			continue
		}
		l := TBLine{AccountAmount: a, Drill: drill("ledger", "account_id", a.ID.String(), "to", ds(asOf))}
		if n := a.Debit - a.Credit; n >= 0 {
			l.BalanceDebit = n
		} else {
			l.BalanceCredit = -n
		}
		tb.TotalDebit += l.BalanceDebit
		tb.TotalCredit += l.BalanceCredit
		tb.Lines = append(tb.Lines, l)
	}
	tb.Balanced = tb.TotalDebit == tb.TotalCredit
	return tb, nil
}

func (h *Handler) trialBalance(w http.ResponseWriter, r *http.Request) {
	asOf, err := web.QDate(r, "as_of", web.Today())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*TrialBalance, error) {
		return TrialBalanceAsOf(ctx, tx, asOf)
	})
}

// ---- profit and loss -------------------------------------------------------------------------

type Line struct {
	AccountID   *uuid.UUID `json:"account_id,omitempty"`
	Code        string     `json:"code,omitempty"`
	Name        string     `json:"name"`
	AmountCents int64      `json:"amount_cents"`
	Drill       *Drill     `json:"drill"`
}

type Section struct {
	Key        string `json:"key"`
	Label      string `json:"label"`
	Lines      []Line `json:"lines"`
	TotalCents int64  `json:"total_cents"`
	Drill      *Drill `json:"drill"`
}

type ProfitAndLoss struct {
	From              web.Date          `json:"from"`
	To                web.Date          `json:"to"`
	Filters           map[string]string `json:"filters"`
	Revenue           Section           `json:"revenue"`
	CostOfSales       Section           `json:"cost_of_sales"`
	GrossProfit       int64             `json:"gross_profit_cents"`
	GrossMarginBP     *int64            `json:"gross_margin_bp"`
	OperatingExpenses Section           `json:"operating_expenses"`
	OperatingProfit   int64             `json:"operating_profit_cents"`
	EBITDA            int64             `json:"ebitda_cents"`
	OtherIncome       Section           `json:"other_income"`
	OtherExpenses     Section           `json:"other_expenses"`
	ProfitBeforeTax   int64             `json:"profit_before_tax_cents"`
	IncomeTax         Section           `json:"income_tax"`
	NetProfit         int64             `json:"net_profit_cents"`
	NetMarginBP       *int64            `json:"net_margin_bp"`
	Comparison        *ProfitAndLoss    `json:"comparison,omitempty"`
}

func bp(num, den int64) *int64 {
	if v, ok := money.Ratio(num, den); ok {
		return &v
	}
	return nil
}

func ProfitAndLossFor(ctx context.Context, q database.Querier, from, to time.Time, d Dims) (*ProfitAndLoss, error) {
	rows, err := movements(ctx, q, from, to, d)
	if err != nil {
		return nil, err
	}
	base := append([]string{"from", ds(from), "to", ds(to)}, d.params()...)
	section := func(key, label string, subtypes ...string) Section {
		in := map[string]bool{}
		for _, s := range subtypes {
			in[s] = true
		}
		sub := ""
		for i, s := range subtypes {
			if i > 0 {
				sub += ","
			}
			sub += s
		}
		s := Section{Key: key, Label: label, Lines: []Line{}, Drill: drill("ledger", append([]string{"subtype", sub}, base...)...)}
		for _, a := range rows {
			if !in[a.Subtype] || (a.Debit == 0 && a.Credit == 0) {
				continue
			}
			id := a.ID
			amt := a.Natural()
			s.Lines = append(s.Lines, Line{AccountID: &id, Code: a.Code, Name: a.Name, AmountCents: amt,
				Drill: drill("ledger", append([]string{"account_id", id.String()}, base...)...)})
			s.TotalCents += amt
		}
		return s
	}
	pl := &ProfitAndLoss{From: web.D(from), To: web.D(to), Filters: d.filters()}
	pl.Revenue = section("revenue", "Revenue", "revenue")
	pl.CostOfSales = section("cost_of_sales", "Cost of sales", "cost_of_sales")
	pl.OperatingExpenses = section("operating_expenses", "Operating expenses", "operating_expense", "depreciation")
	pl.OtherIncome = section("other_income", "Other income", "other_income")
	pl.OtherExpenses = section("other_expenses", "Finance and other costs", "interest", "other_expense")
	pl.IncomeTax = section("income_tax", "Income tax", "income_tax")
	var depreciation int64
	for _, a := range rows {
		if a.Subtype == "depreciation" {
			depreciation += a.Natural()
		}
	}
	pl.GrossProfit = pl.Revenue.TotalCents - pl.CostOfSales.TotalCents
	pl.GrossMarginBP = bp(pl.GrossProfit, pl.Revenue.TotalCents)
	pl.OperatingProfit = pl.GrossProfit - pl.OperatingExpenses.TotalCents
	pl.EBITDA = pl.OperatingProfit + depreciation
	pl.ProfitBeforeTax = pl.OperatingProfit + pl.OtherIncome.TotalCents - pl.OtherExpenses.TotalCents
	pl.NetProfit = pl.ProfitBeforeTax - pl.IncomeTax.TotalCents
	pl.NetMarginBP = bp(pl.NetProfit, pl.Revenue.TotalCents)
	return pl, nil
}

// comparisonRange returns the prior period of equal length, or the same dates a year earlier.
func comparisonRange(mode string, from, to time.Time) (time.Time, time.Time, bool) {
	switch mode {
	case "previous_period":
		days := int(to.Sub(from).Hours()/24) + 1
		// Whole calendar months compare with the previous whole months.
		if from.Day() == 1 && to.AddDate(0, 0, 1).Day() == 1 {
			months := (to.Year()-from.Year())*12 + int(to.Month()-from.Month()) + 1
			f := from.AddDate(0, -months, 0)
			return f, from.AddDate(0, 0, -1), true
		}
		return from.AddDate(0, 0, -days), from.AddDate(0, 0, -1), true
	case "previous_year":
		return from.AddDate(-1, 0, 0), to.AddDate(-1, 0, 0), true
	}
	return from, to, false
}

func (h *Handler) profitAndLoss(w http.ResponseWriter, r *http.Request) {
	from, to, err := readRange(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	d, err := readDims(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	compare := web.QString(r, "compare")
	if compare != "" && compare != "previous_period" && compare != "previous_year" {
		httpx.Fail(w, r, httpx.Invalid(map[string]string{"compare": "use previous_period or previous_year"}))
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*ProfitAndLoss, error) {
		pl, err := ProfitAndLossFor(ctx, tx, from, to, d)
		if err != nil {
			return nil, err
		}
		if cf, ct, ok := comparisonRange(compare, from, to); ok {
			if pl.Comparison, err = ProfitAndLossFor(ctx, tx, cf, ct, d); err != nil {
				return nil, err
			}
		}
		return pl, nil
	})
}

// ---- balance sheet ---------------------------------------------------------------------------

// FinancialYearStart is the first day of the financial year containing day, given the month the
// year ends in (2 = February, the South African default).
func FinancialYearStart(day time.Time, endMonth int) time.Time {
	startMonth := endMonth%12 + 1
	y := day.Year()
	if int(day.Month()) < startMonth {
		y--
	}
	return time.Date(y, time.Month(startMonth), 1, 0, 0, 0, 0, time.UTC)
}

func yearEndMonth(ctx context.Context, q database.Querier) (int, error) {
	var m int
	err := q.QueryRow(ctx, `SELECT financial_year_end_month FROM businesses WHERE id = app_business_id()`).Scan(&m)
	return m, err
}

type BalanceSheet struct {
	AsOf                   web.Date      `json:"as_of"`
	FinancialYearStart     web.Date      `json:"financial_year_start"`
	CurrentAssets          Section       `json:"current_assets"`
	NonCurrentAssets       Section       `json:"non_current_assets"`
	TotalAssets            int64         `json:"total_assets_cents"`
	CurrentLiabilities     Section       `json:"current_liabilities"`
	NonCurrentLiabilities  Section       `json:"non_current_liabilities"`
	TotalLiabilities       int64         `json:"total_liabilities_cents"`
	Equity                 Section       `json:"equity"`
	TotalLiabilitiesEquity int64         `json:"total_liabilities_and_equity_cents"`
	Balanced               bool          `json:"balanced"`
	CurrentRatioBP         *int64        `json:"current_ratio_bp"`
	DebtToEquityBP         *int64        `json:"debt_to_equity_bp"`
	Comparison             *BalanceSheet `json:"comparison,omitempty"`
}

func BalanceSheetAsOf(ctx context.Context, q database.Querier, asOf time.Time) (*BalanceSheet, error) {
	endMonth, err := yearEndMonth(ctx, q)
	if err != nil {
		return nil, err
	}
	fy := FinancialYearStart(asOf, endMonth)
	rows, err := movements(ctx, q, epoch, asOf, Dims{})
	if err != nil {
		return nil, err
	}
	prior, err := ProfitAndLossFor(ctx, q, epoch, fy.AddDate(0, 0, -1), Dims{})
	if err != nil {
		return nil, err
	}
	current, err := ProfitAndLossFor(ctx, q, fy, asOf, Dims{})
	if err != nil {
		return nil, err
	}
	to := ds(asOf)
	section := func(key, label string, subtypes ...string) Section {
		in := map[string]bool{}
		sub := ""
		for i, s := range subtypes {
			in[s] = true
			if i > 0 {
				sub += ","
			}
			sub += s
		}
		s := Section{Key: key, Label: label, Lines: []Line{}, Drill: drill("ledger", "subtype", sub, "to", to)}
		for _, a := range rows {
			if !in[a.Subtype] || (a.Debit == 0 && a.Credit == 0) {
				continue
			}
			id := a.ID
			amt := a.Natural()
			if a.Type == "asset" {
				amt = a.Debit - a.Credit // accumulated depreciation shows as a deduction
			}
			s.Lines = append(s.Lines, Line{AccountID: &id, Code: a.Code, Name: a.Name, AmountCents: amt, Drill: drill("ledger", "account_id", id.String(), "to", to)})
			s.TotalCents += amt
		}
		return s
	}
	bs := &BalanceSheet{AsOf: web.D(asOf), FinancialYearStart: web.D(fy)}
	bs.CurrentAssets = section("current_assets", "Current assets", "bank", "current_asset", "receivable", "inventory")
	bs.NonCurrentAssets = section("non_current_assets", "Non-current assets", "fixed_asset", "accumulated_depreciation")
	bs.CurrentLiabilities = section("current_liabilities", "Current liabilities", "current_liability", "payable", "tax")
	bs.NonCurrentLiabilities = section("non_current_liabilities", "Non-current liabilities", "long_term_liability")
	bs.Equity = section("equity", "Equity", "equity", "retained_earnings")
	if prior.NetProfit != 0 {
		bs.Equity.Lines = append(bs.Equity.Lines, Line{Name: "Profit from earlier years", AmountCents: prior.NetProfit,
			Drill: drill("profit_and_loss", "to", ds(fy.AddDate(0, 0, -1)))})
		bs.Equity.TotalCents += prior.NetProfit
	}
	bs.Equity.Lines = append(bs.Equity.Lines, Line{Name: "Profit for the current year", AmountCents: current.NetProfit,
		Drill: drill("profit_and_loss", "from", ds(fy), "to", to)})
	bs.Equity.TotalCents += current.NetProfit
	bs.TotalAssets = bs.CurrentAssets.TotalCents + bs.NonCurrentAssets.TotalCents
	bs.TotalLiabilities = bs.CurrentLiabilities.TotalCents + bs.NonCurrentLiabilities.TotalCents
	bs.TotalLiabilitiesEquity = bs.TotalLiabilities + bs.Equity.TotalCents
	bs.Balanced = bs.TotalAssets == bs.TotalLiabilitiesEquity
	bs.CurrentRatioBP = bp(bs.CurrentAssets.TotalCents, bs.CurrentLiabilities.TotalCents)
	if bs.Equity.TotalCents > 0 {
		bs.DebtToEquityBP = bp(bs.TotalLiabilities, bs.Equity.TotalCents)
	}
	return bs, nil
}

func (h *Handler) balanceSheet(w http.ResponseWriter, r *http.Request) {
	asOf, err := web.QDate(r, "as_of", web.Today())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	compare := web.QString(r, "compare")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*BalanceSheet, error) {
		bs, err := BalanceSheetAsOf(ctx, tx, asOf)
		if err != nil {
			return nil, err
		}
		if compare == "previous_year" {
			bs.Comparison, err = BalanceSheetAsOf(ctx, tx, asOf.AddDate(-1, 0, 0))
		}
		return bs, err
	})
}

// ---- cash flow -------------------------------------------------------------------------------

type CashFlow struct {
	From         web.Date `json:"from"`
	To           web.Date `json:"to"`
	OpeningCash  int64    `json:"opening_cash_cents"`
	Operating    Section  `json:"operating"`
	Investing    Section  `json:"investing"`
	Financing    Section  `json:"financing"`
	NetChange    int64    `json:"net_change_cents"`
	ClosingCash  int64    `json:"closing_cash_cents"`
	Reconciles   bool     `json:"reconciles"`
	CashInCents  int64    `json:"cash_in_cents"`
	CashOutCents int64    `json:"cash_out_cents"`
}

// CashFlowFor uses the direct method. Every entry that moves a bank account is split by its
// other lines: each counterpart line's credit-minus-debit is cash it brought in. Because entries
// balance, the counterparts sum exactly to the bank movement, and transfers between banks net
// to nothing. The counterpart account's cash-flow category places it in a section.
func CashFlowFor(ctx context.Context, q database.Querier, from, to time.Time) (*CashFlow, error) {
	type row struct {
		AccountAmount
		In  int64 `db:"cash_in"`
		Out int64 `db:"cash_out"`
	}
	rows, err := database.Collect[row](q.Query(ctx, `
		WITH cash_entries AS (
			SELECT DISTINCT l.journal_entry_id FROM journal_lines l JOIN accounts a ON a.id = l.account_id
			JOIN journal_entries e ON e.id = l.journal_entry_id
			WHERE a.subtype = 'bank' AND e.entry_date BETWEEN $1 AND $2)
		SELECT a.id, a.code, a.name, a.type, a.subtype, a.system_key, a.cost_behaviour, a.cash_flow_category,
		       sum(l.debit_cents)::bigint AS debit_cents, sum(l.credit_cents)::bigint AS credit_cents,
		       sum(greatest(l.credit_cents - l.debit_cents, 0))::bigint AS cash_in, sum(greatest(l.debit_cents - l.credit_cents, 0))::bigint AS cash_out
		FROM journal_lines l JOIN accounts a ON a.id = l.account_id
		WHERE l.journal_entry_id IN (SELECT journal_entry_id FROM cash_entries) AND a.subtype <> 'bank'
		GROUP BY a.id ORDER BY a.code`, from, to))
	if err != nil {
		return nil, err
	}
	cf := &CashFlow{From: web.D(from), To: web.D(to)}
	if err := q.QueryRow(ctx, `SELECT
		coalesce(sum(l.debit_cents - l.credit_cents) FILTER (WHERE e.entry_date < $1), 0),
		coalesce(sum(l.debit_cents - l.credit_cents) FILTER (WHERE e.entry_date <= $2), 0)
		FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
		WHERE a.subtype = 'bank'`, from, to).Scan(&cf.OpeningCash, &cf.ClosingCash); err != nil {
		return nil, err
	}
	base := []string{"from", ds(from), "to", ds(to), "cash", "true"}
	// Section totals open the section's lines; each line drills to its account's cash entries.
	sections := map[string]*Section{
		"operating": {Key: "operating", Label: "Operating activities", Lines: []Line{}},
		"investing": {Key: "investing", Label: "Investing activities", Lines: []Line{}},
		"financing": {Key: "financing", Label: "Financing activities", Lines: []Line{}},
	}
	for _, a := range rows {
		amt := a.Credit - a.Debit
		cf.CashInCents += a.In
		cf.CashOutCents += a.Out
		if amt == 0 {
			continue
		}
		id := a.ID
		s := sections[ledger.CashFlowCategory(a.Subtype, a.CashFlowCategory)]
		s.Lines = append(s.Lines, Line{AccountID: &id, Code: a.Code, Name: cashLabel(a.AccountAmount), AmountCents: amt,
			Drill: drill("ledger", append([]string{"account_id", id.String()}, base...)...)})
		s.TotalCents += amt
	}
	cf.Operating, cf.Investing, cf.Financing = *sections["operating"], *sections["investing"], *sections["financing"]
	cf.NetChange = cf.Operating.TotalCents + cf.Investing.TotalCents + cf.Financing.TotalCents
	cf.Reconciles = cf.OpeningCash+cf.NetChange == cf.ClosingCash
	return cf, nil
}

func cashLabel(a AccountAmount) string {
	switch a.Subtype {
	case "receivable":
		return "Receipts from customers"
	case "payable":
		return "Payments to suppliers"
	}
	if a.SystemKey != nil && (*a.SystemKey == ledger.KeyVATOutput || *a.SystemKey == ledger.KeyVATInput) {
		return a.Name + " (on cash sales and purchases)"
	}
	return a.Name
}

func (h *Handler) cashFlow(w http.ResponseWriter, r *http.Request) {
	from, to, err := readRange(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*CashFlow, error) {
		return CashFlowFor(ctx, tx, from, to)
	})
}
