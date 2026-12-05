package reports

import (
	"context"
	"encoding/json"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

// ---- VAT -------------------------------------------------------------------------------------

type VATRate struct {
	TaxRateID  uuid.UUID `json:"tax_rate_id" db:"tax_rate_id"`
	Code       string    `json:"code" db:"code"`
	Name       string    `json:"name" db:"name"`
	RateBP     int64     `json:"rate_bp" db:"rate_bp"`
	OutputBase int64     `json:"output_base_cents" db:"output_base"`
	OutputVAT  int64     `json:"output_vat_cents" db:"output_vat"`
	InputBase  int64     `json:"input_base_cents" db:"input_base"`
	InputVAT   int64     `json:"input_vat_cents" db:"input_vat"`
	Drill      *Drill    `json:"drill" db:"-"`
}

type VATReport struct {
	From               web.Date  `json:"from"`
	To                 web.Date  `json:"to"`
	VATRegistered      bool      `json:"vat_registered"`
	Rates              []VATRate `json:"rates"`
	OutputVAT          int64     `json:"output_vat_cents"`
	InputVAT           int64     `json:"input_vat_cents"`
	NetPayable         int64     `json:"net_payable_cents"`
	LedgerOutputVAT    int64     `json:"ledger_output_vat_cents"`
	LedgerInputVAT     int64     `json:"ledger_input_vat_cents"`
	UntaggedDifference int64     `json:"untagged_difference_cents"`
	OutputDrill        *Drill    `json:"output_drill"`
	InputDrill         *Drill    `json:"input_drill"`
}

// VATFor builds the VAT return from tagged lines. A taxed line belongs to the output side when
// its entry carries VAT output (or, for zero-rated and exempt lines with no VAT line, when it is
// revenue); otherwise it is an input. The ledger movement on the two VAT accounts is shown
// beside it, so a manual entry to a VAT account without a rate shows as a difference.
func VATFor(ctx context.Context, q database.Querier, from, to time.Time) (*VATReport, error) {
	rates, err := database.Collect[VATRate](q.Query(ctx, `
		WITH tagged AS (
			SELECT l.tax_rate_id, l.journal_entry_id, a.system_key, a.type, l.debit_cents, l.credit_cents
			FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
			WHERE l.tax_rate_id IS NOT NULL AND e.entry_date BETWEEN $1 AND $2),
		side AS (SELECT journal_entry_id, bool_or(system_key = 'vat_output') AS is_out, bool_or(system_key = 'vat_input') AS is_in
		         FROM tagged GROUP BY journal_entry_id)
		SELECT r.id AS tax_rate_id, r.code, r.name, r.rate_bp,
		  coalesce(sum(t.credit_cents - t.debit_cents) FILTER (WHERE t.system_key IS DISTINCT FROM 'vat_output' AND t.system_key IS DISTINCT FROM 'vat_input'
		           AND (s.is_out OR (NOT s.is_in AND t.type = 'revenue'))), 0)::bigint AS output_base,
		  coalesce(sum(t.credit_cents - t.debit_cents) FILTER (WHERE t.system_key = 'vat_output'), 0)::bigint AS output_vat,
		  coalesce(sum(t.debit_cents - t.credit_cents) FILTER (WHERE t.system_key IS DISTINCT FROM 'vat_output' AND t.system_key IS DISTINCT FROM 'vat_input'
		           AND NOT (s.is_out OR (NOT s.is_in AND t.type = 'revenue'))), 0)::bigint AS input_base,
		  coalesce(sum(t.debit_cents - t.credit_cents) FILTER (WHERE t.system_key = 'vat_input'), 0)::bigint AS input_vat
		FROM tax_rates r LEFT JOIN tagged t ON t.tax_rate_id = r.id LEFT JOIN side s ON s.journal_entry_id = t.journal_entry_id
		GROUP BY r.id ORDER BY r.rate_bp DESC, r.code`, from, to))
	if err != nil {
		return nil, err
	}
	rep := &VATReport{From: web.D(from), To: web.D(to), Rates: []VATRate{}}
	if err := q.QueryRow(ctx, `SELECT vat_registered FROM businesses WHERE id = app_business_id()`).Scan(&rep.VATRegistered); err != nil {
		return nil, err
	}
	for _, r := range rates {
		if r.OutputBase == 0 && r.OutputVAT == 0 && r.InputBase == 0 && r.InputVAT == 0 {
			continue
		}
		r.Drill = drill("ledger", "tax_rate_id", r.TaxRateID.String(), "from", ds(from), "to", ds(to))
		rep.OutputVAT += r.OutputVAT
		rep.InputVAT += r.InputVAT
		rep.Rates = append(rep.Rates, r)
	}
	rep.NetPayable = rep.OutputVAT - rep.InputVAT
	var outID, inID uuid.UUID
	if err := q.QueryRow(ctx, `SELECT
		(SELECT id FROM accounts WHERE system_key = $3), (SELECT id FROM accounts WHERE system_key = $4),
		coalesce(sum(l.credit_cents - l.debit_cents) FILTER (WHERE a.system_key = $3), 0),
		coalesce(sum(l.debit_cents - l.credit_cents) FILTER (WHERE a.system_key = $4), 0)
		FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
		WHERE e.entry_date BETWEEN $1 AND $2 AND a.system_key IN ($3, $4)`, from, to, ledger.KeyVATOutput, ledger.KeyVATInput).
		Scan(&outID, &inID, &rep.LedgerOutputVAT, &rep.LedgerInputVAT); err != nil {
		return nil, err
	}
	rep.UntaggedDifference = (rep.LedgerOutputVAT - rep.LedgerInputVAT) - rep.NetPayable
	rep.OutputDrill = drill("ledger", "account_id", outID.String(), "from", ds(from), "to", ds(to))
	rep.InputDrill = drill("ledger", "account_id", inID.String(), "from", ds(from), "to", ds(to))
	return rep, nil
}

func (h *Handler) vat(w http.ResponseWriter, r *http.Request) {
	from, to, err := readRange(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*VATReport, error) {
		return VATFor(ctx, tx, from, to)
	})
}

// ---- ageing ----------------------------------------------------------------------------------

type AgeingDocument struct {
	ID          uuid.UUID `json:"id" db:"id"`
	Number      string    `json:"number" db:"number"`
	ContactID   uuid.UUID `json:"contact_id" db:"contact_id"`
	ContactName string    `json:"contact_name" db:"contact_name"`
	DocDate     web.Date  `json:"date" db:"doc_date"`
	DueDate     web.Date  `json:"due_date" db:"due_date"`
	Outstanding int64     `json:"outstanding_cents" db:"outstanding"`
	DaysOverdue int       `json:"days_overdue" db:"days_overdue"`
	Bucket      string    `json:"bucket" db:"-"`
}

type Buckets struct {
	Current int64 `json:"current_cents"`
	D1to30  int64 `json:"days_1_30_cents"`
	D31to60 int64 `json:"days_31_60_cents"`
	D61to90 int64 `json:"days_61_90_cents"`
	D90Plus int64 `json:"days_over_90_cents"`
	Total   int64 `json:"total_cents"`
}

func (b *Buckets) add(d *AgeingDocument) {
	switch {
	case d.DaysOverdue <= 0:
		d.Bucket, b.Current = "current", b.Current+d.Outstanding
	case d.DaysOverdue <= 30:
		d.Bucket, b.D1to30 = "1_30", b.D1to30+d.Outstanding
	case d.DaysOverdue <= 60:
		d.Bucket, b.D31to60 = "31_60", b.D31to60+d.Outstanding
	case d.DaysOverdue <= 90:
		d.Bucket, b.D61to90 = "61_90", b.D61to90+d.Outstanding
	default:
		d.Bucket, b.D90Plus = "over_90", b.D90Plus+d.Outstanding
	}
	b.Total += d.Outstanding
}

type AgeingContact struct {
	ContactID   uuid.UUID        `json:"contact_id"`
	ContactName string           `json:"contact_name"`
	Buckets     Buckets          `json:"buckets"`
	Documents   []AgeingDocument `json:"documents"`
	Drill       *Drill           `json:"drill"`
}

type Ageing struct {
	Kind                string          `json:"kind"`
	AsOf                web.Date        `json:"as_of"`
	Contacts            []AgeingContact `json:"contacts"`
	Totals              Buckets         `json:"totals"`
	ControlAccountCents int64           `json:"control_account_cents"`
	Difference          int64           `json:"difference_cents"`
	ControlDrill        *Drill          `json:"control_drill"`
	AverageDaysOverdue  int             `json:"weighted_days_overdue"`
}

// AgeingAsOf rebuilds what was outstanding at a date: documents issued by then and not voided by
// then, less payments dated by then that were not reversed by then. Its total is shown beside the
// control account so any difference is visible.
func AgeingAsOf(ctx context.Context, q database.Querier, kind string, asOf time.Time) (*Ageing, error) {
	sql := `
		SELECT i.id, i.number, i.customer_id AS contact_id, c.name AS contact_name, i.issue_date AS doc_date, i.due_date,
		  i.total_cents - coalesce((SELECT sum(pa.amount_cents) FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
		     LEFT JOIN journal_entries re ON re.id = p.reversal_entry_id
		     WHERE pa.invoice_id = i.id AND p.payment_date <= $1 AND (p.reversal_entry_id IS NULL OR re.entry_date > $1)), 0) AS outstanding,
		  ($1::date - i.due_date) AS days_overdue
		FROM invoices i JOIN customers c ON c.id = i.customer_id LEFT JOIN journal_entries ve ON ve.id = i.void_journal_entry_id
		WHERE i.status <> 'draft' AND i.issue_date <= $1 AND (i.void_journal_entry_id IS NULL OR ve.entry_date > $1)`
	key, view := ledger.KeyAR, "invoices"
	if kind == "payables" {
		sql = `
		SELECT b.id, b.number, b.supplier_id AS contact_id, s.name AS contact_name, b.bill_date AS doc_date, b.due_date,
		  b.total_cents - coalesce((SELECT sum(pa.amount_cents) FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id
		     LEFT JOIN journal_entries re ON re.id = p.reversal_entry_id
		     WHERE pa.bill_id = b.id AND p.payment_date <= $1 AND (p.reversal_entry_id IS NULL OR re.entry_date > $1)), 0) AS outstanding,
		  ($1::date - b.due_date) AS days_overdue
		FROM bills b JOIN suppliers s ON s.id = b.supplier_id LEFT JOIN journal_entries ve ON ve.id = b.void_journal_entry_id
		WHERE b.status <> 'draft' AND b.bill_date <= $1 AND (b.void_journal_entry_id IS NULL OR ve.entry_date > $1)`
		key, view = ledger.KeyAP, "bills"
	}
	docs, err := database.Collect[AgeingDocument](q.Query(ctx, `SELECT * FROM (`+sql+`) x WHERE outstanding <> 0 ORDER BY contact_name, due_date`, asOf))
	if err != nil {
		return nil, err
	}
	ag := &Ageing{Kind: kind, AsOf: web.D(asOf), Contacts: []AgeingContact{}}
	idx := map[uuid.UUID]int{}
	var weighted int64
	for i := range docs {
		d := docs[i]
		j, ok := idx[d.ContactID]
		if !ok {
			param := "customer_id"
			if kind == "payables" {
				param = "supplier_id"
			}
			idx[d.ContactID] = len(ag.Contacts)
			j = len(ag.Contacts)
			ag.Contacts = append(ag.Contacts, AgeingContact{ContactID: d.ContactID, ContactName: d.ContactName, Documents: []AgeingDocument{},
				Drill: drill(view, param, d.ContactID.String(), "status", "outstanding")})
		}
		c := &ag.Contacts[j]
		c.Buckets.add(&d)
		ag.Totals.add(&AgeingDocument{DaysOverdue: d.DaysOverdue, Outstanding: d.Outstanding})
		c.Documents = append(c.Documents, d)
		if d.DaysOverdue > 0 {
			weighted += int64(d.DaysOverdue) * d.Outstanding
		}
	}
	if ag.Totals.Total > 0 {
		ag.AverageDaysOverdue = int(weighted / ag.Totals.Total)
	}
	var controlID uuid.UUID
	if err := q.QueryRow(ctx, `SELECT a.id, coalesce((SELECT sum(l.debit_cents - l.credit_cents) FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
		WHERE l.account_id = a.id AND e.entry_date <= $2), 0) FROM accounts a WHERE a.system_key = $1`, key, asOf).Scan(&controlID, &ag.ControlAccountCents); err != nil {
		return nil, err
	}
	if kind == "payables" {
		ag.ControlAccountCents = -ag.ControlAccountCents
	}
	ag.Difference = ag.ControlAccountCents - ag.Totals.Total
	ag.ControlDrill = drill("ledger", "account_id", controlID.String(), "to", ds(asOf))
	return ag, nil
}

func (h *Handler) agedReceivables(w http.ResponseWriter, r *http.Request) {
	h.ageing(w, r, "receivables", authz.SalesView)
}
func (h *Handler) agedPayables(w http.ResponseWriter, r *http.Request) {
	h.ageing(w, r, "payables", authz.PurchasesView)
}

func (h *Handler) ageing(w http.ResponseWriter, r *http.Request, kind string, perm authz.Permission) {
	asOf, err := web.QDate(r, "as_of", web.Today())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Ageing, error) {
		if !p.Can(perm) {
			return nil, httpx.Forbidden("your role does not allow this")
		}
		return AgeingAsOf(ctx, tx, kind, asOf)
	})
}

// ---- profitability ---------------------------------------------------------------------------

type ProfitRow struct {
	ID               *uuid.UUID `json:"id" db:"id"`
	Name             string     `json:"name" db:"name"`
	Revenue          int64      `json:"revenue_cents" db:"revenue"`
	DirectCosts      int64      `json:"direct_costs_cents" db:"direct_costs"`
	GrossProfit      int64      `json:"gross_profit_cents" db:"-"`
	GrossMarginBP    *int64     `json:"gross_margin_bp" db:"-"`
	Overheads        int64      `json:"overheads_cents" db:"overheads"`
	Contribution     int64      `json:"contribution_cents" db:"-"`
	ShareOfRevenueBP *int64     `json:"share_of_revenue_bp" db:"-"`
	Quantity         *money.Qty `json:"quantity,omitempty" db:"quantity"`
	Drill            *Drill     `json:"drill" db:"-"`
}

type Profitability struct {
	Dimension   string      `json:"dimension"`
	From        web.Date    `json:"from"`
	To          web.Date    `json:"to"`
	Rows        []ProfitRow `json:"rows"`
	Unallocated ProfitRow   `json:"unallocated"`
	Total       ProfitRow   `json:"total"`
	CostBasis   string      `json:"cost_basis"`
}

var dimensionColumn = map[string]struct{ column, table, param string }{
	"customer":    {"customer_id", "customers", "customer_id"},
	"project":     {"project_id", "projects", "project_id"},
	"job":         {"job_id", "jobs", "job_id"},
	"cost_centre": {"cost_centre_id", "cost_centres", "cost_centre_id"},
}

// ProfitabilityFor splits revenue and costs by a dimension tag on journal lines. Lines without
// the tag are reported as unallocated so the rows always add up to the profit and loss. For
// products, revenue comes from invoice lines and cost from each product's standard cost price.
func ProfitabilityFor(ctx context.Context, q database.Querier, dim string, from, to time.Time) (*Profitability, error) {
	out := &Profitability{Dimension: dim, From: web.D(from), To: web.D(to), Rows: []ProfitRow{}, CostBasis: "ledger"}
	if dim == "product" {
		rows, err := database.Collect[ProfitRow](q.Query(ctx, `
			SELECT p.id, p.name, sum(l.subtotal_cents)::bigint AS revenue,
			       coalesce(sum(round(l.quantity * coalesce(p.cost_price_cents, 0))), 0)::bigint AS direct_costs, 0::bigint AS overheads,
			       sum(l.quantity) AS quantity
			FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id JOIN products p ON p.id = l.product_id
			WHERE i.status IN ('issued','partially_paid','paid') AND i.issue_date BETWEEN $1 AND $2
			GROUP BY p.id ORDER BY sum(l.subtotal_cents) DESC`, from, to))
		if err != nil {
			return nil, err
		}
		pl, err := ProfitAndLossFor(ctx, q, from, to, Dims{})
		if err != nil {
			return nil, err
		}
		var allocated int64
		for i := range rows {
			allocated += rows[i].Revenue
			rows[i].Drill = drill("invoices", "product_id", rows[i].ID.String(), "from", ds(from), "to", ds(to))
		}
		out.Rows = rows
		out.CostBasis = "standard_cost"
		out.Unallocated = ProfitRow{Name: "Revenue not from product lines", Revenue: pl.Revenue.TotalCents - allocated}
		finish(out, pl.Revenue.TotalCents)
		return out, nil
	}
	d, ok := dimensionColumn[dim]
	if !ok {
		return nil, httpx.Invalid(map[string]string{"dimension": "use customer, project, job, cost_centre or product"})
	}
	rows, err := database.Collect[ProfitRow](q.Query(ctx, `
		SELECT l.`+d.column+` AS id, coalesce(t.name, 'Unallocated') AS name,
		  coalesce(sum(l.credit_cents - l.debit_cents) FILTER (WHERE a.subtype IN ('revenue','other_income')), 0)::bigint AS revenue,
		  coalesce(sum(l.debit_cents - l.credit_cents) FILTER (WHERE a.subtype = 'cost_of_sales'), 0)::bigint AS direct_costs,
		  coalesce(sum(l.debit_cents - l.credit_cents) FILTER (WHERE a.type = 'expense' AND a.subtype NOT IN ('cost_of_sales','income_tax')), 0)::bigint AS overheads,
		  NULL::numeric AS quantity
		FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
		LEFT JOIN `+d.table+` t ON t.id = l.`+d.column+`
		WHERE e.entry_date BETWEEN $1 AND $2 AND a.type IN ('revenue','expense') AND a.subtype <> 'income_tax'
		GROUP BY l.`+d.column+`, t.name ORDER BY 3 DESC`, from, to))
	if err != nil {
		return nil, err
	}
	var totalRevenue int64
	for _, r := range rows {
		totalRevenue += r.Revenue
		if r.ID == nil {
			out.Unallocated = r
			out.Unallocated.Name = "Not tagged"
			continue
		}
		r.Drill = drill("ledger", d.param, r.ID.String(), "type", "revenue,expense", "from", ds(from), "to", ds(to))
		out.Rows = append(out.Rows, r)
	}
	finish(out, totalRevenue)
	return out, nil
}

func finish(p *Profitability, totalRevenue int64) {
	calc := func(r *ProfitRow) {
		r.GrossProfit = r.Revenue - r.DirectCosts
		r.GrossMarginBP = bp(r.GrossProfit, r.Revenue)
		r.Contribution = r.GrossProfit - r.Overheads
		r.ShareOfRevenueBP = bp(r.Revenue, totalRevenue)
	}
	p.Total = ProfitRow{Name: "Total"}
	for i := range p.Rows {
		calc(&p.Rows[i])
		p.Total.Revenue += p.Rows[i].Revenue
		p.Total.DirectCosts += p.Rows[i].DirectCosts
		p.Total.Overheads += p.Rows[i].Overheads
	}
	calc(&p.Unallocated)
	p.Total.Revenue += p.Unallocated.Revenue
	p.Total.DirectCosts += p.Unallocated.DirectCosts
	p.Total.Overheads += p.Unallocated.Overheads
	calc(&p.Total)
}

func (h *Handler) profitability(w http.ResponseWriter, r *http.Request) {
	from, to, err := readRange(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	dim := web.QString(r, "dimension")
	if dim == "" {
		dim = "customer"
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Profitability, error) {
		return ProfitabilityFor(ctx, tx, dim, from, to)
	})
}

// ---- break-even ------------------------------------------------------------------------------

type BreakEven struct {
	From                 web.Date `json:"from"`
	To                   web.Date `json:"to"`
	Days                 int      `json:"days"`
	Revenue              int64    `json:"revenue_cents"`
	VariableCosts        int64    `json:"variable_costs_cents"`
	FixedCosts           int64    `json:"fixed_costs_cents"`
	Contribution         int64    `json:"contribution_cents"`
	ContributionMarginBP *int64   `json:"contribution_margin_bp"`
	BreakEvenRevenue     *int64   `json:"break_even_revenue_cents"`
	MonthlyFixedCosts    int64    `json:"monthly_fixed_costs_cents"`
	MonthlyBreakEven     *int64   `json:"monthly_break_even_revenue_cents"`
	MarginOfSafetyBP     *int64   `json:"margin_of_safety_bp"`
	Reachable            bool     `json:"reachable"`
	UnclassifiedCosts    int64    `json:"unclassified_costs_cents"`
	VariableDrill        *Drill   `json:"variable_drill"`
	FixedDrill           *Drill   `json:"fixed_drill"`
}

// BreakEvenFor classifies expense accounts by cost behaviour (cost of sales is variable unless
// set otherwise; anything unset counts as fixed and is reported). Income tax is excluded.
// Monthly figures scale the period by 30.4375 days a month.
func BreakEvenFor(ctx context.Context, q database.Querier, from, to time.Time) (*BreakEven, error) {
	rows, err := movements(ctx, q, from, to, Dims{})
	if err != nil {
		return nil, err
	}
	be := &BreakEven{From: web.D(from), To: web.D(to), Days: int(to.Sub(from).Hours()/24) + 1}
	for _, a := range rows {
		switch {
		case a.Type == "revenue" && a.Subtype == "revenue":
			be.Revenue += a.Natural()
		case a.Type == "expense" && a.Subtype != "income_tax":
			behaviour := ""
			if a.CostBehaviour != nil {
				behaviour = *a.CostBehaviour
			} else if a.Subtype == "cost_of_sales" {
				behaviour = "variable"
			}
			switch behaviour {
			case "variable":
				be.VariableCosts += a.Natural()
			case "fixed":
				be.FixedCosts += a.Natural()
			default:
				be.FixedCosts += a.Natural()
				be.UnclassifiedCosts += a.Natural()
			}
		}
	}
	be.Contribution = be.Revenue - be.VariableCosts
	be.ContributionMarginBP = bp(be.Contribution, be.Revenue)
	be.MonthlyFixedCosts = money.MulDiv(be.FixedCosts, 304375, int64(be.Days)*10000)
	if be.ContributionMarginBP != nil && *be.ContributionMarginBP > 0 {
		be.Reachable = true
		v := money.MulDiv(be.FixedCosts, 10000, *be.ContributionMarginBP)
		be.BreakEvenRevenue = &v
		m := money.MulDiv(be.MonthlyFixedCosts, 10000, *be.ContributionMarginBP)
		be.MonthlyBreakEven = &m
		be.MarginOfSafetyBP = bp(be.Revenue-v, be.Revenue)
	}
	be.VariableDrill = drill("ledger", "subtype", "cost_of_sales", "from", ds(from), "to", ds(to))
	be.FixedDrill = drill("ledger", "subtype", "operating_expense,depreciation,interest,other_expense", "from", ds(from), "to", ds(to))
	return be, nil
}

func (h *Handler) breakEven(w http.ResponseWriter, r *http.Request) {
	from, to, err := readRange(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*BreakEven, error) {
		return BreakEvenFor(ctx, tx, from, to)
	})
}

// ---- snapshots -------------------------------------------------------------------------------

// Snapshots freeze a generated report (for a board pack, a lender or a funding application). The
// live report is always recomputed; a snapshot records what was shared and when.
type Snapshot struct {
	ID          uuid.UUID       `json:"id" db:"id"`
	Kind        string          `json:"kind" db:"kind"`
	PeriodStart web.Date        `json:"period_start" db:"period_start"`
	PeriodEnd   web.Date        `json:"period_end" db:"period_end"`
	Payload     json.RawMessage `json:"payload,omitempty" db:"payload"`
	GeneratedBy string          `json:"generated_by" db:"generated_by"`
	GeneratedAt time.Time       `json:"generated_at" db:"generated_at"`
}

type SnapshotInput struct {
	Kind string   `json:"kind"`
	From web.Date `json:"from"`
	To   web.Date `json:"to"`
}

func (in SnapshotInput) Validate() map[string]string {
	v := validate.V{}
	v.OneOf("kind", in.Kind, "trial_balance", "profit_and_loss", "balance_sheet", "cash_flow", "vat", "aged_receivables", "aged_payables")
	if in.To.IsZero() {
		v.Add("to", "is required")
	}
	if !in.From.IsZero() && !in.To.IsZero() && in.To.Before(in.From.Time) {
		v.Add("to", "must not be before from")
	}
	return v.Result()
}

// Generate builds a report by kind; readiness uses it for its report pack.
func Generate(ctx context.Context, q database.Querier, kind string, from, to time.Time) (any, error) {
	if from.IsZero() {
		from = time.Date(to.Year(), to.Month(), 1, 0, 0, 0, 0, time.UTC)
	}
	switch kind {
	case "trial_balance":
		return TrialBalanceAsOf(ctx, q, to)
	case "profit_and_loss":
		return ProfitAndLossFor(ctx, q, from, to, Dims{})
	case "balance_sheet":
		return BalanceSheetAsOf(ctx, q, to)
	case "cash_flow":
		return CashFlowFor(ctx, q, from, to)
	case "vat":
		return VATFor(ctx, q, from, to)
	case "aged_receivables":
		return AgeingAsOf(ctx, q, "receivables", to)
	case "aged_payables":
		return AgeingAsOf(ctx, q, "payables", to)
	}
	return nil, httpx.Invalid(map[string]string{"kind": "unknown report"})
}

func (h *Handler) createSnapshot(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in SnapshotInput) (*Snapshot, error) {
		rep, err := Generate(ctx, tx, in.Kind, in.From.Time, in.To.Time)
		if err != nil {
			return nil, err
		}
		from := in.From.Time
		if from.IsZero() {
			from = in.To.Time
		}
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO financial_reports (business_id, kind, period_start, period_end, payload, generated_by)
			VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, p.BusinessID, in.Kind, from, in.To, rep, p.UserID).Scan(&id); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "report.snapshot", "financial_report", id.String(), nil, in); err != nil {
			return nil, err
		}
		return loadSnapshot(ctx, tx, id)
	})
}

func loadSnapshot(ctx context.Context, tx pgx.Tx, id uuid.UUID) (*Snapshot, error) {
	s, err := database.One[Snapshot](tx.Query(ctx, `SELECT f.id, f.kind, f.period_start, f.period_end, f.payload, u.full_name AS generated_by, f.generated_at
		FROM financial_reports f JOIN users u ON u.id = f.generated_by WHERE f.id = $1`, id))
	if database.NotFound(err) {
		return nil, httpx.NotFound("report")
	}
	return &s, err
}

func (h *Handler) listSnapshots(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Snapshot], error) {
		rows, err := database.Collect[Snapshot](tx.Query(ctx, `SELECT f.id, f.kind, f.period_start, f.period_end, NULL::jsonb AS payload,
			u.full_name AS generated_by, f.generated_at FROM financial_reports f JOIN users u ON u.id = f.generated_by
			ORDER BY f.generated_at DESC LIMIT 200`))
		return httpx.List[Snapshot]{Data: rows}, err
	})
}

func (h *Handler) getSnapshot(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Snapshot, error) {
		return loadSnapshot(ctx, tx, id)
	})
}
