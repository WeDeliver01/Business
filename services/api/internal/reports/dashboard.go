package reports

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/business"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

// Metric is a dashboard figure. Previous, when set, is the comparable earlier figure.
type Metric struct {
	Key      string `json:"key"`
	Label    string `json:"label"`
	Unit     string `json:"unit"` // cents, bp, count, months, days
	Value    *int64 `json:"value"`
	Previous *int64 `json:"previous,omitempty"`
	Hint     string `json:"hint,omitempty"`
	Drill    *Drill `json:"drill"`
}

type MonthPoint struct {
	Month    string `json:"month"` // YYYY-MM
	Revenue  int64  `json:"revenue_cents" db:"revenue"`
	Expenses int64  `json:"expenses_cents" db:"expenses"`
	Profit   int64  `json:"net_profit_cents" db:"-"`
	CashIn   int64  `json:"cash_in_cents" db:"cash_in"`
	CashOut  int64  `json:"cash_out_cents" db:"cash_out"`
	Cash     int64  `json:"closing_cash_cents" db:"-"`
	Drill    *Drill `json:"drill" db:"-"`
}

type Alert struct {
	Severity string `json:"severity"` // critical, warning, info
	Code     string `json:"code"`
	Title    string `json:"title"`
	Body     string `json:"body"`
	Drill    *Drill `json:"drill"`
}

type Ranked struct {
	ID     uuid.UUID `json:"id" db:"id"`
	Name   string    `json:"name" db:"name"`
	Amount int64     `json:"amount_cents" db:"amount"`
	Drill  *Drill    `json:"drill" db:"-"`
}

type Dashboard struct {
	AsOf         web.Date     `json:"as_of"`
	Metrics      []Metric     `json:"metrics"`
	Months       []MonthPoint `json:"months"`
	Alerts       []Alert      `json:"alerts"`
	TopCustomers []Ranked     `json:"top_customers"`
	TopExpenses  []Ranked     `json:"top_expenses"`
}

func i64(v int64) *int64 { return &v }

// DashboardFor gathers the overview. Everything comes from the ledger and open documents; no
// figure is stored. Metrics the caller's role may not see are left out rather than zeroed.
func DashboardFor(ctx context.Context, q database.Querier, p *authz.Principal, today time.Time) (*Dashboard, error) {
	d := &Dashboard{AsOf: web.D(today), Metrics: []Metric{}, Alerts: []Alert{}, TopCustomers: []Ranked{}, TopExpenses: []Ranked{}}
	settings, err := business.LoadSettings(ctx, q)
	if err != nil {
		return nil, err
	}
	endMonth, err := yearEndMonth(ctx, q)
	if err != nil {
		return nil, err
	}
	monthStart := time.Date(today.Year(), today.Month(), 1, 0, 0, 0, 0, time.UTC)
	prevStart := monthStart.AddDate(0, -1, 0)
	prevSameDay := prevStart.AddDate(0, 0, today.Day()-1)
	if prevSameDay.Month() != prevStart.Month() {
		prevSameDay = monthStart.AddDate(0, 0, -1)
	}
	fy := FinancialYearStart(today, endMonth)
	t := ds(today)

	// 12 months of revenue, expenses and cash movement.
	first := monthStart.AddDate(0, -11, 0)
	type monthRow struct {
		Month    time.Time `db:"month"`
		Revenue  int64     `db:"revenue"`
		Expenses int64     `db:"expenses"`
		CashIn   int64     `db:"cash_in"`
		CashOut  int64     `db:"cash_out"`
	}
	rows, err := database.Collect[monthRow](q.Query(ctx, `
		SELECT date_trunc('month', e.entry_date)::date AS month,
		  coalesce(sum(l.credit_cents - l.debit_cents) FILTER (WHERE a.type = 'revenue'), 0)::bigint AS revenue,
		  coalesce(sum(l.debit_cents - l.credit_cents) FILTER (WHERE a.type = 'expense'), 0)::bigint AS expenses,
		  coalesce(sum(l.debit_cents) FILTER (WHERE a.subtype = 'bank' AND NOT e.is_transfer), 0)::bigint AS cash_in,
		  coalesce(sum(l.credit_cents) FILTER (WHERE a.subtype = 'bank' AND NOT e.is_transfer), 0)::bigint AS cash_out
		FROM journal_lines l JOIN accounts a ON a.id = l.account_id
		JOIN (SELECT je.id, je.entry_date, NOT EXISTS (SELECT 1 FROM journal_lines x JOIN accounts xa ON xa.id = x.account_id
		        WHERE x.journal_entry_id = je.id AND xa.subtype <> 'bank') AS is_transfer FROM journal_entries je WHERE je.entry_date BETWEEN $1 AND $2) e
		  ON e.id = l.journal_entry_id
		GROUP BY 1 ORDER BY 1`, first, today))
	if err != nil {
		return nil, err
	}
	var cash int64
	if err := q.QueryRow(ctx, `SELECT coalesce(sum(l.debit_cents - l.credit_cents), 0) FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
		JOIN accounts a ON a.id = l.account_id WHERE a.subtype = 'bank' AND e.entry_date < $1`, first).Scan(&cash); err != nil {
		return nil, err
	}
	byMonth := map[string]monthRow{}
	for _, r := range rows {
		byMonth[r.Month.Format("2006-01")] = r
	}
	for i := 0; i < 12; i++ {
		m := first.AddDate(0, i, 0)
		key := m.Format("2006-01")
		r := byMonth[key]
		end := m.AddDate(0, 1, -1)
		if end.After(today) {
			end = today
		}
		cash += r.CashIn - r.CashOut
		d.Months = append(d.Months, MonthPoint{Month: key, Revenue: r.Revenue, Expenses: r.Expenses, Profit: r.Revenue - r.Expenses,
			CashIn: r.CashIn, CashOut: r.CashOut, Cash: cash, Drill: drill("profit_and_loss", "from", ds(m), "to", ds(end))})
	}

	add := func(perm authz.Permission, m Metric) {
		if p.Can(perm) {
			d.Metrics = append(d.Metrics, m)
		}
	}
	var cashNow int64
	if err := q.QueryRow(ctx, `SELECT coalesce(sum(l.debit_cents - l.credit_cents), 0) FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
		JOIN accounts a ON a.id = l.account_id WHERE a.subtype = 'bank' AND e.entry_date <= $1`, today).Scan(&cashNow); err != nil {
		return nil, err
	}
	// Average net cash movement over the last three full months, excluding transfers.
	var burn int64
	for _, mp := range d.Months[8:11] {
		burn += mp.CashOut - mp.CashIn
	}
	burn /= 3
	var runway *int64
	if burn > 0 {
		runway = i64(money.MulDiv(cashNow, 10, burn)) // tenths of a month
	}
	add(authz.BankingView, Metric{Key: "cash", Label: "Cash in bank", Unit: "cents", Value: i64(cashNow),
		Drill: drill("ledger", "subtype", "bank", "to", t)})
	add(authz.BankingView, Metric{Key: "monthly_burn", Label: "Average monthly net outflow", Unit: "cents", Value: i64(burn),
		Hint: "Last three full months, transfers excluded. Negative means cash grew.", Drill: drill("cash_flow", "from", ds(first.AddDate(0, 8, 0)), "to", ds(monthStart.AddDate(0, 0, -1)))})
	if runway != nil {
		add(authz.BankingView, Metric{Key: "runway", Label: "Cash runway", Unit: "tenths_of_month", Value: runway,
			Hint: "Cash in bank divided by the average monthly net outflow.", Drill: drill("cash_flow", "from", ds(first.AddDate(0, 8, 0)), "to", t)})
	}

	mtd, err := ProfitAndLossFor(ctx, q, monthStart, today, Dims{})
	if err != nil {
		return nil, err
	}
	prev, err := ProfitAndLossFor(ctx, q, prevStart, prevSameDay, Dims{})
	if err != nil {
		return nil, err
	}
	ytd, err := ProfitAndLossFor(ctx, q, fy, today, Dims{})
	if err != nil {
		return nil, err
	}
	add(authz.ReportsView, Metric{Key: "revenue_mtd", Label: "Revenue this month", Unit: "cents", Value: i64(mtd.Revenue.TotalCents),
		Previous: i64(prev.Revenue.TotalCents), Hint: "Compared with the same days last month.", Drill: mtd.Revenue.Drill})
	add(authz.ReportsView, Metric{Key: "gross_margin_mtd", Label: "Gross margin this month", Unit: "bp", Value: mtd.GrossMarginBP,
		Previous: prev.GrossMarginBP, Drill: drill("profit_and_loss", "from", ds(monthStart), "to", t)})
	add(authz.ReportsView, Metric{Key: "net_profit_mtd", Label: "Net profit this month", Unit: "cents", Value: i64(mtd.NetProfit),
		Previous: i64(prev.NetProfit), Drill: drill("profit_and_loss", "from", ds(monthStart), "to", t)})
	add(authz.ReportsView, Metric{Key: "net_profit_ytd", Label: "Net profit this financial year", Unit: "cents", Value: i64(ytd.NetProfit),
		Drill: drill("profit_and_loss", "from", ds(fy), "to", t)})

	var arTotal, arOverdue, arOverdueCount, apTotal, apDue7, apDue7Count, apOverdue int64
	if err := q.QueryRow(ctx, `SELECT
		coalesce(sum(total_cents - amount_paid_cents), 0), coalesce(sum(total_cents - amount_paid_cents) FILTER (WHERE due_date < $1), 0),
		count(*) FILTER (WHERE due_date < $1)
		FROM invoices WHERE status IN ('issued','partially_paid')`, today).Scan(&arTotal, &arOverdue, &arOverdueCount); err != nil {
		return nil, err
	}
	if err := q.QueryRow(ctx, `SELECT
		coalesce(sum(total_cents - amount_paid_cents), 0),
		coalesce(sum(total_cents - amount_paid_cents) FILTER (WHERE due_date BETWEEN $1 AND $1::date + 7), 0),
		count(*) FILTER (WHERE due_date BETWEEN $1 AND $1::date + 7),
		coalesce(sum(total_cents - amount_paid_cents) FILTER (WHERE due_date < $1), 0)
		FROM bills WHERE status IN ('posted','partially_paid')`, today).Scan(&apTotal, &apDue7, &apDue7Count, &apOverdue); err != nil {
		return nil, err
	}
	add(authz.SalesView, Metric{Key: "receivables", Label: "Owed to you", Unit: "cents", Value: i64(arTotal), Drill: drill("aged_receivables", "as_of", t)})
	add(authz.SalesView, Metric{Key: "receivables_overdue", Label: "Overdue from customers", Unit: "cents", Value: i64(arOverdue),
		Drill: drill("invoices", "status", "overdue", "as_of", ds(today))})
	add(authz.PurchasesView, Metric{Key: "payables", Label: "You owe suppliers", Unit: "cents", Value: i64(apTotal), Drill: drill("aged_payables", "as_of", t)})
	add(authz.PurchasesView, Metric{Key: "payables_due_7", Label: "Bills due in 7 days", Unit: "cents", Value: i64(apDue7),
		Drill: drill("bills", "status", "outstanding", "due_from", ds(today), "due_to", ds(today.AddDate(0, 0, 7)))})

	var vatNet int64
	if err := q.QueryRow(ctx, `SELECT coalesce(sum(l.credit_cents - l.debit_cents), 0) FROM journal_lines l JOIN accounts a ON a.id = l.account_id
		JOIN journal_entries e ON e.id = l.journal_entry_id WHERE a.system_key IN ($1, $2) AND e.entry_date <= $3`,
		ledger.KeyVATOutput, ledger.KeyVATInput, today).Scan(&vatNet); err != nil {
		return nil, err
	}
	add(authz.ReportsView, Metric{Key: "vat_position", Label: "VAT owed (refund if negative)", Unit: "cents", Value: i64(vatNet),
		Hint: "Balance of the VAT accounts; payments to SARS reduce it.", Drill: drill("ledger", "subtype", "tax", "to", t)})

	var unrec, unrecOld int64
	var oldest *time.Time
	if err := q.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE txn_date < $1::date - 30), min(txn_date)
		FROM bank_transactions WHERE status = 'unreconciled'`, today).Scan(&unrec, &unrecOld, &oldest); err != nil {
		return nil, err
	}
	add(authz.BankingView, Metric{Key: "unreconciled", Label: "Bank lines to reconcile", Unit: "count", Value: i64(unrec),
		Drill: drill("bank_transactions", "status", "unreconciled")})

	// Top customers by revenue over 12 months and the largest expense accounts over 3 months.
	if p.Can(authz.SalesView) {
		d.TopCustomers, err = database.Collect[Ranked](q.Query(ctx, `
			SELECT c.id, c.name, sum(l.credit_cents - l.debit_cents)::bigint AS amount
			FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
			JOIN customers c ON c.id = l.customer_id
			WHERE a.type = 'revenue' AND e.entry_date BETWEEN $1 AND $2 GROUP BY c.id HAVING sum(l.credit_cents - l.debit_cents) <> 0
			ORDER BY 3 DESC LIMIT 5`, first, today))
		if err != nil {
			return nil, err
		}
		for i := range d.TopCustomers {
			d.TopCustomers[i].Drill = drill("ledger", "customer_id", d.TopCustomers[i].ID.String(), "type", "revenue", "from", ds(first), "to", t)
		}
	}
	if p.Can(authz.ReportsView) {
		from3 := monthStart.AddDate(0, -3, 0)
		d.TopExpenses, err = database.Collect[Ranked](q.Query(ctx, `
			SELECT a.id, a.name, sum(l.debit_cents - l.credit_cents)::bigint AS amount
			FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
			WHERE a.type = 'expense' AND e.entry_date BETWEEN $1 AND $2 GROUP BY a.id HAVING sum(l.debit_cents - l.credit_cents) <> 0
			ORDER BY 3 DESC LIMIT 5`, from3, today))
		if err != nil {
			return nil, err
		}
		for i := range d.TopExpenses {
			d.TopExpenses[i].Drill = drill("ledger", "account_id", d.TopExpenses[i].ID.String(), "from", ds(from3), "to", t)
		}
	}

	// Alerts, most severe first.
	alert := func(perm authz.Permission, a Alert) {
		if p.Can(perm) {
			d.Alerts = append(d.Alerts, a)
		}
	}
	if runway != nil && *runway < 30 {
		alert(authz.BankingView, Alert{"critical", "short_runway", "Less than three months of cash",
			fmt.Sprintf("At the recent rate of outflow, cash lasts about %d.%d months.", *runway/10, *runway%10), drill("cash_flow", "from", ds(first.AddDate(0, 8, 0)), "to", t)})
	}
	if cashNow < settings.LowCashThresholdCents {
		alert(authz.BankingView, Alert{"warning", "low_cash", "Cash is below your threshold",
			fmt.Sprintf("Cash in bank is %s against a threshold of %s.", money.Format(cashNow), money.Format(settings.LowCashThresholdCents)),
			drill("ledger", "subtype", "bank", "to", t)})
	}
	for _, kind := range []string{"receivables", "payables"} {
		perm := authz.SalesView
		if kind == "payables" {
			perm = authz.PurchasesView
		}
		if !p.Can(perm) {
			continue
		}
		ag, err := AgeingAsOf(ctx, q, kind, today)
		if err != nil {
			return nil, err
		}
		if ag.Difference != 0 {
			d.Alerts = append(d.Alerts, Alert{"critical", kind + "_control_mismatch", "Control account does not agree with open documents",
				fmt.Sprintf("The %s control account differs from the open documents by %s. A journal posted to it without a document is the usual cause.", kind, money.Format(ag.Difference)),
				ag.ControlDrill})
		}
	}
	if arOverdueCount > 0 {
		alert(authz.SalesView, Alert{"warning", "overdue_invoices", fmt.Sprintf("%d overdue invoice%s", arOverdueCount, plural(arOverdueCount)),
			fmt.Sprintf("%s is past its due date.", money.Format(arOverdue)), drill("invoices", "status", "overdue", "as_of", ds(today))})
	}
	if apOverdue > 0 {
		alert(authz.PurchasesView, Alert{"warning", "overdue_bills", "Bills past their due date",
			fmt.Sprintf("%s owed to suppliers is overdue.", money.Format(apOverdue)), drill("bills", "status", "overdue", "as_of", ds(today))})
	}
	if unrecOld > 0 {
		alert(authz.BankingView, Alert{"warning", "stale_reconciliation", fmt.Sprintf("%d bank line%s older than 30 days not reconciled", unrecOld, plural(unrecOld)),
			"Unreconciled lines mean the ledger may be missing income or expenses.", drill("bank_transactions", "status", "unreconciled", "to", ds(today.AddDate(0, 0, -30)))})
	}
	if mtd.Revenue.TotalCents > 0 && mtd.NetProfit < 0 {
		alert(authz.ReportsView, Alert{"warning", "loss_mtd", "Loss-making month so far",
			fmt.Sprintf("Expenses exceed revenue by %s this month.", money.Format(-mtd.NetProfit)), drill("profit_and_loss", "from", ds(monthStart), "to", t)})
	}
	if apDue7Count > 0 {
		alert(authz.PurchasesView, Alert{"info", "bills_due", fmt.Sprintf("%d bill%s due this week", apDue7Count, plural(apDue7Count)),
			fmt.Sprintf("%s falls due in the next 7 days.", money.Format(apDue7)), drill("bills", "status", "outstanding", "due_from", ds(today), "due_to", ds(today.AddDate(0, 0, 7)))})
	}
	var openMonths int64
	if err := q.QueryRow(ctx, `SELECT count(DISTINCT date_trunc('month', e.entry_date)) FROM journal_entries e
		WHERE e.entry_date < date_trunc('month', $1::date) - interval '1 month'
		  AND NOT EXISTS (SELECT 1 FROM accounting_periods ap WHERE ap.status = 'closed' AND e.entry_date BETWEEN ap.start_date AND ap.end_date)`,
		today).Scan(&openMonths); err != nil {
		return nil, err
	}
	if openMonths > 0 {
		alert(authz.PeriodsClose, Alert{"info", "periods_open", fmt.Sprintf("%d earlier month%s not closed", openMonths, plural(openMonths)),
			"Closing a month locks it against back-dated changes.", drill("accounting_periods")})
	}
	// The series carries revenue and expenses (reports) and cash (banking); strip what the role
	// may not see so the chart cannot leak figures the metrics withhold.
	seeReports, seeCash := p.Can(authz.ReportsView), p.Can(authz.BankingView)
	if !seeReports && !seeCash {
		d.Months = []MonthPoint{}
	}
	for i := range d.Months {
		if !seeReports {
			d.Months[i].Revenue, d.Months[i].Expenses, d.Months[i].Profit, d.Months[i].Drill = 0, 0, 0, nil
		}
		if !seeCash {
			d.Months[i].CashIn, d.Months[i].CashOut, d.Months[i].Cash = 0, 0, 0
		}
	}

	return d, nil
}

func plural(n int64) string {
	if n == 1 {
		return ""
	}
	return "s"
}

func (h *Handler) dashboard(w http.ResponseWriter, r *http.Request) {
	today, err := web.QDate(r, "as_of", web.Today())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Dashboard, error) {
		return DashboardFor(ctx, tx, p, today)
	})
}
