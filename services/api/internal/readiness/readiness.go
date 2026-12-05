// Package readiness scores how ready a business is to face a lender, investor or auditor. Each
// check is computed from the ledger and records, carries its evidence, says what to fix and
// links to where to fix it. The report pack bundles the statements a funder asks for.
package readiness

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
	"github.com/wedeliver01/business-os/services/api/internal/reports"
)

type Handler struct{ db *database.DB }

func NewHandler(db *database.DB) *Handler { return &Handler{db: db} }

func (h *Handler) Routes(r chi.Router) {
	view := authz.Require(authz.ReadinessView)
	r.With(view).Get("/readiness", h.live)
	r.With(view).Get("/readiness/assessments", h.history)
	r.With(authz.Require(authz.ReadinessManage)).Post("/readiness/assessments", h.record)
	r.With(view, authz.Require(authz.ReportsView)).Get("/readiness/pack", h.pack)
}

type Check struct {
	Key       string `json:"key"`
	Category  string `json:"category"`
	Title     string `json:"title"`
	Status    string `json:"status"` // pass, partial, fail
	Points    int    `json:"points"`
	MaxPoints int    `json:"max_points"`
	Evidence  string `json:"evidence"`
	Fix       string `json:"fix,omitempty"`
	Link      string `json:"link,omitempty"`
}

type Category struct {
	Key       string `json:"key"`
	Label     string `json:"label"`
	Points    int    `json:"points"`
	MaxPoints int    `json:"max_points"`
	Score     int    `json:"score"`
}

type Assessment struct {
	AsOf       web.Date   `json:"as_of"`
	Score      int        `json:"score"`
	Grade      string     `json:"grade"`
	Categories []Category `json:"categories"`
	Checks     []Check    `json:"checks"`
	NextSteps  []Check    `json:"next_steps"`
}

// VATThresholdCents is the compulsory VAT registration threshold on a date: R1 million until
// 31 March 2026 and R2.3 million from 1 April 2026 (SARS, Budget 2026).
func VATThresholdCents(day time.Time) int64 {
	if day.Before(time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC)) {
		return 100_000_000
	}
	return 230_000_000
}

type builder struct{ checks []Check }

func (b *builder) add(cat, key, title string, max int, status, evidence, fix, link string) {
	pts := 0
	switch status {
	case "pass":
		pts = max
	case "partial":
		pts = max / 2
	}
	if status == "pass" {
		fix = ""
	}
	b.checks = append(b.checks, Check{Key: key, Category: cat, Title: title, Status: status, Points: pts, MaxPoints: max, Evidence: evidence, Fix: fix, Link: link})
}

func tier(ok, partial bool) string {
	switch {
	case ok:
		return "pass"
	case partial:
		return "partial"
	}
	return "fail"
}

func pct(bp int64) string { return fmt.Sprintf("%d.%d%%", bp/100, (bp%100)/10) }

// Assess runs every check as of a date.
func Assess(ctx context.Context, q database.Querier, asOf time.Time) (*Assessment, error) {
	b := &builder{}
	monthStart := time.Date(asOf.Year(), asOf.Month(), 1, 0, 0, 0, 0, time.UTC)
	yearAgo := asOf.AddDate(-1, 0, 1)

	// ---- records
	var lines90, rec90, stale int64
	if err := q.QueryRow(ctx, `SELECT count(*) FILTER (WHERE status <> 'excluded' AND txn_date > $1::date - 90),
		count(*) FILTER (WHERE status = 'reconciled' AND txn_date > $1::date - 90),
		count(*) FILTER (WHERE status = 'unreconciled' AND txn_date < $1::date - 30) FROM bank_transactions WHERE txn_date <= $1`, asOf).
		Scan(&lines90, &rec90, &stale); err != nil {
		return nil, err
	}
	if lines90 == 0 {
		b.add("records", "bank_reconciled", "Bank accounts reconciled", 8, "fail", "No bank statement lines imported in the last 90 days.",
			"Import your bank statements so every rand in and out is accounted for.", "/banking")
	} else {
		r, _ := money.Ratio(rec90, lines90)
		b.add("records", "bank_reconciled", "Bank accounts reconciled", 8, tier(r >= 9500, r >= 7000),
			fmt.Sprintf("%s of %d statement lines in the last 90 days are reconciled.", pct(r), lines90),
			"Reconcile the remaining lines; funders test cash against statements first.", "/banking/reconcile")
	}
	b.add("records", "stale_unreconciled", "No old unreconciled items", 4, tier(stale == 0, stale <= 5),
		count(stale, "statement line older than 30 days is", "statement lines older than 30 days are")+" unreconciled.", "Clear the oldest unreconciled lines.", "/banking/reconcile")

	var openMonths int64
	if err := q.QueryRow(ctx, `SELECT count(DISTINCT date_trunc('month', e.entry_date)) FROM journal_entries e
		WHERE e.entry_date < date_trunc('month', $1::date) - interval '1 month'
		  AND NOT EXISTS (SELECT 1 FROM accounting_periods ap WHERE ap.status = 'closed' AND e.entry_date BETWEEN ap.start_date AND ap.end_date)`, asOf).Scan(&openMonths); err != nil {
		return nil, err
	}
	b.add("records", "periods_closed", "Past months closed", 6, tier(openMonths == 0, openMonths <= 2),
		count(openMonths, "month before last month is", "months before last month are")+" still open.", "Review and close completed months so figures cannot change after you share them.", "/finances/periods")

	var suspense int64
	if err := q.QueryRow(ctx, `SELECT coalesce(sum(abs(bal)), 0) FROM (SELECT sum(l.debit_cents - l.credit_cents) AS bal FROM journal_lines l
		JOIN accounts a ON a.id = l.account_id JOIN journal_entries e ON e.id = l.journal_entry_id
		WHERE a.system_key IN ($2, $3) AND e.entry_date <= $1 GROUP BY a.id) x`, asOf, ledger.KeySuspense, ledger.KeyUncategorised).Scan(&suspense); err != nil {
		return nil, err
	}
	b.add("records", "no_suspense", "Nothing left in suspense or uncategorised", 6, tier(suspense == 0, suspense < 500000),
		fmt.Sprintf("%s sits in suspense or uncategorised accounts.", money.Format(suspense)), "Reallocate those amounts to the right accounts.", "/transactions")

	ar, err := reports.AgeingAsOf(ctx, q, "receivables", asOf)
	if err != nil {
		return nil, err
	}
	ap, err := reports.AgeingAsOf(ctx, q, "payables", asOf)
	if err != nil {
		return nil, err
	}
	diff := abs(ar.Difference) + abs(ap.Difference)
	b.add("records", "control_accounts", "Debtors and creditors agree with the ledger", 6, tier(diff == 0, false),
		fmt.Sprintf("Open invoices and bills differ from the control accounts by %s.", money.Format(diff)),
		"Find journals posted to debtors or creditors without a document.", "/reports/aged-receivables")

	// ---- compliance
	var reg, addr, email, vatNo *string
	var vatRegistered bool
	if err := q.QueryRow(ctx, `SELECT registration_number, address, email, vat_number, vat_registered FROM businesses WHERE id = app_business_id()`).
		Scan(&reg, &addr, &email, &vatNo, &vatRegistered); err != nil {
		return nil, err
	}
	var gaps []string
	for i, s := range []*string{reg, addr, email} {
		if s == nil || *s == "" {
			gaps = append(gaps, []string{"registration number", "address", "email"}[i])
		}
	}
	missing := len(gaps)
	detail := "Registration number, address and email are on file."
	if missing > 0 {
		detail = "Missing: " + strings.Join(gaps, ", ") + "."
	}
	b.add("compliance", "business_profile", "Company details complete", 5, tier(missing == 0, missing == 1),
		detail, "Complete the business profile.", "/settings")

	var turnover int64
	if err := q.QueryRow(ctx, `SELECT coalesce(sum(l.credit_cents - l.debit_cents), 0) FROM journal_lines l JOIN accounts a ON a.id = l.account_id
		JOIN journal_entries e ON e.id = l.journal_entry_id WHERE a.subtype IN ('revenue','other_income') AND e.entry_date BETWEEN $1 AND $2`, yearAgo, asOf).Scan(&turnover); err != nil {
		return nil, err
	}
	threshold := VATThresholdCents(asOf)
	switch {
	case vatRegistered && (vatNo == nil || *vatNo == ""):
		b.add("compliance", "vat_status", "VAT registration in order", 8, "fail", "Marked as VAT registered without a VAT number.", "Add the VAT number to the business profile.", "/settings")
	case vatRegistered:
		b.add("compliance", "vat_status", "VAT registration in order", 8, "pass", "VAT registered with number "+*vatNo+".", "", "")
	case turnover >= threshold:
		b.add("compliance", "vat_status", "VAT registration in order", 8, "fail",
			fmt.Sprintf("Income over the last 12 months is %s, above the %s compulsory registration threshold.", money.Format(turnover), money.Format(threshold)),
			"Register for VAT with SARS within 21 days of exceeding the threshold.", "/settings")
	default:
		b.add("compliance", "vat_status", "VAT registration in order", 8, "pass",
			fmt.Sprintf("Not registered; 12-month income of %s is below the %s threshold.", money.Format(turnover), money.Format(threshold)), "", "")
	}

	var regDocs, taxDocs int64
	if err := q.QueryRow(ctx, `SELECT count(*) FILTER (WHERE category = 'registration'), count(*) FILTER (WHERE category = 'tax')
		FROM documents WHERE deleted_at IS NULL`).Scan(&regDocs, &taxDocs); err != nil {
		return nil, err
	}
	b.add("compliance", "documents", "Registration and tax documents on file", 7, tier(regDocs > 0 && taxDocs > 0, regDocs > 0 || taxDocs > 0),
		count(regDocs, "registration document", "registration documents")+" and "+count(taxDocs, "tax document", "tax documents")+" uploaded.",
		"Upload company registration documents and a recent tax clearance or compliance status pin.", "/settings/documents")

	// ---- financial health
	ttm, err := reports.ProfitAndLossFor(ctx, q, yearAgo, asOf, reports.Dims{})
	if err != nil {
		return nil, err
	}
	q3, err := reports.ProfitAndLossFor(ctx, q, monthStart.AddDate(0, -3, 0), monthStart.AddDate(0, 0, -1), reports.Dims{})
	if err != nil {
		return nil, err
	}
	prior3, err := reports.ProfitAndLossFor(ctx, q, monthStart.AddDate(0, -6, 0), monthStart.AddDate(0, -3, -1), reports.Dims{})
	if err != nil {
		return nil, err
	}
	b.add("health", "profitable", "Profitable over the last 12 months", 8, tier(ttm.NetProfit > 0, q3.NetProfit > 0),
		fmt.Sprintf("Net profit of %s over 12 months; %s over the last three full months.", money.Format(ttm.NetProfit), money.Format(q3.NetProfit)),
		"Use the profitability report to find loss-making customers, jobs or costs.", "/reports/profitability")

	bs, err := reports.BalanceSheetAsOf(ctx, q, asOf)
	if err != nil {
		return nil, err
	}
	if bs.CurrentRatioBP == nil {
		b.add("health", "current_ratio", "Short-term assets cover short-term debts", 6, tier(bs.CurrentAssets.TotalCents > 0, false),
			"No current liabilities.", "", "/reports/balance-sheet")
	} else {
		cr := *bs.CurrentRatioBP
		b.add("health", "current_ratio", "Short-term assets cover short-term debts", 6, tier(cr >= 15000, cr >= 10000),
			fmt.Sprintf("Current ratio is %d.%02d (current assets over current liabilities).", cr/10000, (cr%10000)/100),
			"Collect overdue debtors or move short-term debt to longer terms.", "/reports/balance-sheet")
	}

	cf, err := reports.CashFlowFor(ctx, q, monthStart.AddDate(0, -3, 0), monthStart.AddDate(0, 0, -1))
	if err != nil {
		return nil, err
	}
	burn := -(cf.Operating.TotalCents + cf.Investing.TotalCents) / 3
	switch {
	case burn <= 0:
		b.add("health", "runway", "Cash runway", 8, "pass", fmt.Sprintf("Operating cash grew by %s over the last three months.", money.Format(-burn*3)), "", "/forecasting")
	default:
		months := money.MulDiv(cf.ClosingCash, 10, burn)
		b.add("health", "runway", "Cash runway", 8, tier(months >= 60, months >= 30),
			fmt.Sprintf("About %d.%d months of cash at the recent outflow of %s a month.", months/10, months%10, money.Format(burn)),
			"Build a forecast scenario to plan the gap.", "/forecasting")
	}

	if ar.Totals.Total == 0 {
		b.add("health", "debtor_quality", "Debtors are collectable", 4, "pass", "No amounts owed by customers.", "", "")
	} else {
		share, _ := money.Ratio(ar.Totals.D90Plus, ar.Totals.Total)
		b.add("health", "debtor_quality", "Debtors are collectable", 4, tier(share < 1000, share < 2500),
			fmt.Sprintf("%s of debtors (%s) is more than 90 days overdue.", pct(share), money.Format(ar.Totals.D90Plus)),
			"Chase or provide for long-overdue invoices.", "/reports/aged-receivables")
	}

	growth := q3.Revenue.TotalCents - prior3.Revenue.TotalCents
	b.add("health", "revenue_trend", "Revenue holding or growing", 4, tier(q3.Revenue.TotalCents > 0 && growth >= 0, q3.Revenue.TotalCents > 0),
		fmt.Sprintf("Last three months %s against %s for the three before.", money.Format(q3.Revenue.TotalCents), money.Format(prior3.Revenue.TotalCents)),
		"Explain the trend in your pack if revenue fell.", "/reports/profit-and-loss")

	// ---- governance
	var firstEntry *time.Time
	if err := q.QueryRow(ctx, `SELECT min(entry_date) FROM journal_entries WHERE source_type <> 'opening_balance'`).Scan(&firstEntry); err != nil {
		return nil, err
	}
	months := 0
	if firstEntry != nil {
		months = (asOf.Year()-firstEntry.Year())*12 + int(asOf.Month()-firstEntry.Month())
	}
	b.add("governance", "history", "Twelve months of records", 6, tier(months >= 12, months >= 6),
		count(months, "month", "months")+" of transactions recorded.", "Capture historical months, or explain the short history.", "/banking")

	var forecasts, recentPacks int64
	if err := q.QueryRow(ctx, `SELECT (SELECT count(*) FROM forecast_scenarios) + (SELECT count(*) FROM forecast_snapshots WHERE as_of > $1::date - 31),
		(SELECT count(*) FROM financial_reports WHERE generated_at > $1::date - 45)`, asOf).Scan(&forecasts, &recentPacks); err != nil {
		return nil, err
	}
	b.add("governance", "forecast", "A cash forecast is maintained", 4, tier(forecasts > 0, false),
		count(forecasts, "forecast scenario or recent forecast snapshot", "forecast scenarios or recent forecast snapshots")+".", "Create at least one forecast scenario.", "/forecasting")
	b.add("governance", "management_accounts", "Management accounts produced recently", 5, tier(recentPacks > 0, false),
		count(recentPacks, "saved report", "saved reports")+" in the last 45 days.", "Save this month's statements as a snapshot.", "/reports")

	var finUsers, mfaUsers int64
	if err := q.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE u.mfa_enabled) FROM business_members m JOIN users u ON u.id = m.user_id
		WHERE m.status = 'active' AND m.role IN ('owner','administrator','finance_manager','accountant')`).Scan(&finUsers, &mfaUsers); err != nil {
		return nil, err
	}
	b.add("governance", "mfa", "Finance users protect their accounts", 5, tier(finUsers > 0 && mfaUsers == finUsers, mfaUsers > 0),
		fmt.Sprintf("%d of %d people with financial access use two-factor sign-in.", mfaUsers, finUsers), "Turn on two-factor sign-in under your profile.", "/settings/security")

	// ---- totals
	a := &Assessment{AsOf: web.D(asOf), Checks: b.checks, NextSteps: []Check{}}
	labels := []struct{ key, label string }{{"records", "Record keeping"}, {"compliance", "Compliance"}, {"health", "Financial health"}, {"governance", "Reporting and controls"}}
	var got, max int
	for _, l := range labels {
		c := Category{Key: l.key, Label: l.label}
		for _, ch := range b.checks {
			if ch.Category == l.key {
				c.Points += ch.Points
				c.MaxPoints += ch.MaxPoints
			}
		}
		if c.MaxPoints > 0 {
			c.Score = c.Points * 100 / c.MaxPoints
		}
		got, max = got+c.Points, max+c.MaxPoints
		a.Categories = append(a.Categories, c)
	}
	a.Score = got * 100 / max
	switch {
	case a.Score >= 85:
		a.Grade = "ready"
	case a.Score >= 65:
		a.Grade = "nearly_ready"
	default:
		a.Grade = "not_ready"
	}
	// Largest missing points first.
	for _, c := range b.checks {
		if c.Status != "pass" {
			a.NextSteps = append(a.NextSteps, c)
		}
	}
	for i := 1; i < len(a.NextSteps); i++ {
		for j := i; j > 0 && a.NextSteps[j].MaxPoints-a.NextSteps[j].Points > a.NextSteps[j-1].MaxPoints-a.NextSteps[j-1].Points; j-- {
			a.NextSteps[j], a.NextSteps[j-1] = a.NextSteps[j-1], a.NextSteps[j]
		}
	}
	return a, nil
}

func abs(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}

func (h *Handler) live(w http.ResponseWriter, r *http.Request) {
	asOf, err := web.QDate(r, "as_of", web.Today())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Assessment, error) {
		return Assess(ctx, tx, asOf)
	})
}

type Stored struct {
	ID         uuid.UUID       `json:"id" db:"id"`
	Score      int             `json:"score" db:"score"`
	Checks     json.RawMessage `json:"assessment,omitempty" db:"checks"`
	AssessedBy string          `json:"assessed_by" db:"assessed_by"`
	AssessedAt time.Time       `json:"assessed_at" db:"assessed_at"`
}

func (h *Handler) record(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Stored, error) {
		a, err := Assess(ctx, tx, web.Today())
		if err != nil {
			return nil, err
		}
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO readiness_assessments (business_id, score, checks, assessed_by) VALUES ($1,$2,$3,$4) RETURNING id`,
			p.BusinessID, a.Score, a, p.UserID).Scan(&id); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "readiness.assess", "readiness_assessment", id.String(), nil, map[string]int{"score": a.Score}); err != nil {
			return nil, err
		}
		s, err := database.One[Stored](tx.Query(ctx, `SELECT r.id, r.score, r.checks, u.full_name AS assessed_by, r.assessed_at
			FROM readiness_assessments r JOIN users u ON u.id = r.assessed_by WHERE r.id = $1`, id))
		return &s, err
	})
}

func (h *Handler) history(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Stored], error) {
		rows, err := database.Collect[Stored](tx.Query(ctx, `SELECT r.id, r.score, NULL::jsonb AS checks, u.full_name AS assessed_by, r.assessed_at
			FROM readiness_assessments r JOIN users u ON u.id = r.assessed_by ORDER BY r.assessed_at DESC LIMIT 100`))
		return httpx.List[Stored]{Data: rows}, err
	})
}

type PackDocument struct {
	ID        uuid.UUID `json:"id" db:"id"`
	Category  string    `json:"category" db:"category"`
	Filename  string    `json:"filename" db:"filename"`
	PeriodEnd *web.Date `json:"period_end" db:"period_end"`
	CreatedAt time.Time `json:"uploaded_at" db:"created_at"`
}

type Pack struct {
	Business        map[string]any         `json:"business"`
	AsOf            web.Date               `json:"as_of"`
	GeneratedAt     time.Time              `json:"generated_at"`
	Readiness       *Assessment            `json:"readiness"`
	BalanceSheet    *reports.BalanceSheet  `json:"balance_sheet"`
	ProfitAndLoss   *reports.ProfitAndLoss `json:"profit_and_loss_12_months"`
	CurrentYear     *reports.ProfitAndLoss `json:"profit_and_loss_year_to_date"`
	CashFlow        *reports.CashFlow      `json:"cash_flow_12_months"`
	AgedReceivables *reports.Ageing        `json:"aged_receivables"`
	AgedPayables    *reports.Ageing        `json:"aged_payables"`
	Documents       []PackDocument         `json:"supporting_documents"`
}

// pack bundles what a lender or investor asks for, all as of one date. Statements in it are the
// same computations as the live reports.
func (h *Handler) pack(w http.ResponseWriter, r *http.Request) {
	asOf, err := web.QDate(r, "as_of", web.Today())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Pack, error) {
		pk := &Pack{AsOf: web.D(asOf), GeneratedAt: time.Now().UTC(), Business: map[string]any{}}
		var legal string
		var trading, reg, vat *string
		var fye int
		if err := tx.QueryRow(ctx, `SELECT legal_name, trading_name, registration_number, vat_number, financial_year_end_month FROM businesses WHERE id = app_business_id()`).
			Scan(&legal, &trading, &reg, &vat, &fye); err != nil {
			return nil, err
		}
		pk.Business = map[string]any{"legal_name": legal, "trading_name": trading, "registration_number": reg, "vat_number": vat, "financial_year_end_month": fye}
		var err error
		if pk.Readiness, err = Assess(ctx, tx, asOf); err != nil {
			return nil, err
		}
		if pk.BalanceSheet, err = reports.BalanceSheetAsOf(ctx, tx, asOf); err != nil {
			return nil, err
		}
		from := asOf.AddDate(-1, 0, 1)
		if pk.ProfitAndLoss, err = reports.ProfitAndLossFor(ctx, tx, from, asOf, reports.Dims{}); err != nil {
			return nil, err
		}
		if pk.CurrentYear, err = reports.ProfitAndLossFor(ctx, tx, pk.BalanceSheet.FinancialYearStart.Time, asOf, reports.Dims{}); err != nil {
			return nil, err
		}
		if pk.CashFlow, err = reports.CashFlowFor(ctx, tx, from, asOf); err != nil {
			return nil, err
		}
		if pk.AgedReceivables, err = reports.AgeingAsOf(ctx, tx, "receivables", asOf); err != nil {
			return nil, err
		}
		if pk.AgedPayables, err = reports.AgeingAsOf(ctx, tx, "payables", asOf); err != nil {
			return nil, err
		}
		if pk.Documents, err = database.Collect[PackDocument](tx.Query(ctx, `SELECT id, category, filename, period_end, created_at FROM documents
			WHERE deleted_at IS NULL AND category IN ('registration','tax','financial_statement','management_accounts','contract','asset_register')
			ORDER BY category, created_at DESC`)); err != nil {
			return nil, err
		}
		return pk, audit.Record(ctx, tx, "readiness.pack", "business", p.BusinessID.String(), nil, map[string]string{"as_of": asOf.Format("2006-01-02")})
	})
}

// count writes "1 thing" or "n things", so detail lines read as sentences.
func count[N ~int | ~int64](n N, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", n, many)
}
