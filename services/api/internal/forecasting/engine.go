// Package forecasting projects the bank balance day by day. It is deterministic and every line
// is explainable: committed items come from documents and commitments that exist today; the
// run-rate layer extends recent operating cash flow for sales and spending not yet invoiced;
// scenarios adjust either layer. No figure is produced by a model the user cannot inspect.
package forecasting

import (
	"context"
	"sort"
	"strconv"
	"time"

	"github.com/google/uuid"
	"github.com/wedeliver01/business-os/services/api/internal/business"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

// Item is one expected cash movement. Amount is positive for inflows, negative for outflows.
type Item struct {
	Date     web.Date   `json:"date"`
	Label    string     `json:"label"`
	Amount   int64      `json:"amount_cents"`
	Layer    string     `json:"layer"`  // committed, run_rate, scenario
	Source   string     `json:"source"` // invoice, bill, purchase_order, recurring, vat, run_rate, assumption
	SourceID *uuid.UUID `json:"source_id,omitempty"`
	Note     string     `json:"note,omitempty"`
	Overdue  bool       `json:"overdue,omitempty"`
}

type Day struct {
	Date    web.Date `json:"date"`
	In      int64    `json:"in_cents"`
	Out     int64    `json:"out_cents"`
	Closing int64    `json:"closing_cents"`
}

type Checkpoint struct {
	Days    int      `json:"days"`
	Date    web.Date `json:"date"`
	Closing int64    `json:"closing_cents"`
}

type Basis struct {
	OpeningCash          int64 `json:"opening_cash_cents"`
	DSODays              int   `json:"collection_days"`
	DPODays              int   `json:"payment_days"`
	RunRateInPerDay      int64 `json:"run_rate_in_per_day_cents"`
	RunRateOutPerDay     int64 `json:"run_rate_out_per_day_cents"`
	TrailingDays         int   `json:"trailing_days"`
	RecurringOutPerMonth int64 `json:"recurring_out_per_month_cents"`
	IncludeRunRate       bool  `json:"include_run_rate"`
}

type Forecast struct {
	AsOf           web.Date     `json:"as_of"`
	Horizon        int          `json:"horizon_days"`
	ScenarioID     *uuid.UUID   `json:"scenario_id,omitempty"`
	ScenarioName   string       `json:"scenario_name"`
	Basis          Basis        `json:"basis"`
	Days           []Day        `json:"days"`
	Items          []Item       `json:"items"`
	Checkpoints    []Checkpoint `json:"checkpoints"`
	TotalIn        int64        `json:"total_in_cents"`
	TotalOut       int64        `json:"total_out_cents"`
	Lowest         int64        `json:"lowest_cents"`
	LowestDate     web.Date     `json:"lowest_date"`
	FirstNegative  *web.Date    `json:"first_negative_date"`
	BelowThreshold *web.Date    `json:"first_below_threshold_date"`
	Threshold      int64        `json:"low_cash_threshold_cents"`
}

// Assumption is a scenario adjustment.
type Assumption struct {
	ID          uuid.UUID  `json:"id" db:"id"`
	Kind        string     `json:"kind" db:"kind"`
	Label       string     `json:"label" db:"label"`
	ChangeBP    *int64     `json:"change_bp" db:"change_bp"`
	DelayDays   *int       `json:"delay_days" db:"delay_days"`
	AmountCents *int64     `json:"amount_cents" db:"amount_cents"`
	Direction   *string    `json:"direction" db:"direction"`
	Frequency   *string    `json:"frequency" db:"frequency"`
	StartDate   *web.Date  `json:"start_date" db:"start_date"`
	CustomerID  *uuid.UUID `json:"customer_id" db:"customer_id"`
}

type Options struct {
	AsOf           time.Time
	Horizon        int
	IncludeRunRate bool
	ScenarioID     *uuid.UUID
	ScenarioName   string
	Assumptions    []Assumption
}

const trailing = 90

func clampDate(d, min time.Time) time.Time {
	if d.Before(min) {
		return min
	}
	return d
}

// step returns the next occurrence after d for a frequency.
func step(d time.Time, frequency string) time.Time {
	switch frequency {
	case "weekly":
		return d.AddDate(0, 0, 7)
	case "quarterly":
		return d.AddDate(0, 3, 0)
	case "annually":
		return d.AddDate(1, 0, 0)
	}
	return d.AddDate(0, 1, 0)
}

// Build runs the forecast inside the caller's tenant-scoped transaction.
func Build(ctx context.Context, q database.Querier, o Options) (*Forecast, error) {
	asOf, end := o.AsOf, o.AsOf.AddDate(0, 0, o.Horizon)
	tomorrow := asOf.AddDate(0, 0, 1)
	settings, err := business.LoadSettings(ctx, q)
	if err != nil {
		return nil, err
	}
	f := &Forecast{AsOf: web.D(asOf), Horizon: o.Horizon, ScenarioID: o.ScenarioID, ScenarioName: o.ScenarioName, Items: []Item{},
		Threshold: settings.LowCashThresholdCents}
	if f.ScenarioName == "" {
		f.ScenarioName = "Baseline"
	}
	b := &f.Basis
	b.IncludeRunRate, b.TrailingDays = o.IncludeRunRate, trailing
	if err := q.QueryRow(ctx, `SELECT coalesce(sum(l.debit_cents - l.credit_cents), 0) FROM journal_lines l
		JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
		WHERE a.subtype = 'bank' AND e.entry_date <= $1`, asOf).Scan(&b.OpeningCash); err != nil {
		return nil, err
	}

	// Collection and payment periods from the last year of settled documents, weighted by amount.
	var dso, dpo *float64
	if err := q.QueryRow(ctx, `SELECT
		(SELECT sum((p.payment_date - i.issue_date) * a.amount_cents)::float / nullif(sum(a.amount_cents), 0)
		 FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN invoices i ON i.id = a.invoice_id
		 WHERE p.status = 'posted' AND p.payment_date BETWEEN $1::date - 365 AND $1),
		(SELECT sum((p.payment_date - b.bill_date) * a.amount_cents)::float / nullif(sum(a.amount_cents), 0)
		 FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN bills b ON b.id = a.bill_id
		 WHERE p.status = 'posted' AND p.payment_date BETWEEN $1::date - 365 AND $1)`, asOf).Scan(&dso, &dpo); err != nil {
		return nil, err
	}
	b.DSODays, b.DPODays = settings.DefaultPaymentTermsDays, 30
	if dso != nil {
		b.DSODays = int(*dso + 0.5)
	}
	if dpo != nil {
		b.DPODays = int(*dpo + 0.5)
	}

	// Scenario adjustments that change committed items.
	revenueBP, costBP := int64(0), int64(0)
	delayAll := 0
	delayFor := map[uuid.UUID]int{}
	for _, a := range o.Assumptions {
		switch a.Kind {
		case "revenue_change":
			revenueBP += deref(a.ChangeBP)
		case "cost_change":
			costBP += deref(a.ChangeBP)
		case "payment_delay":
			d := 0
			if a.DelayDays != nil {
				d = *a.DelayDays
			}
			if a.CustomerID != nil {
				delayFor[*a.CustomerID] += d
			} else {
				delayAll += d
			}
		}
	}

	// 1. Open invoices: due date shifted by how late this customer has paid over the last year.
	type openDoc struct {
		ID        uuid.UUID `db:"id"`
		Number    string    `db:"number"`
		ContactID uuid.UUID `db:"contact_id"`
		Contact   string    `db:"contact"`
		DueDate   time.Time `db:"due_date"`
		Balance   int64     `db:"balance"`
		AvgLate   *float64  `db:"avg_late"`
	}
	invs, err := database.Collect[openDoc](q.Query(ctx, `
		SELECT i.id, i.number, i.customer_id AS contact_id, c.name AS contact, i.due_date, i.total_cents - i.amount_paid_cents AS balance,
		  (SELECT sum((p.payment_date - pi.due_date) * a.amount_cents)::float / nullif(sum(a.amount_cents), 0)
		   FROM payment_allocations a JOIN payments p ON p.id = a.payment_id JOIN invoices pi ON pi.id = a.invoice_id
		   WHERE pi.customer_id = i.customer_id AND p.status = 'posted' AND p.payment_date BETWEEN $1::date - 365 AND $1) AS avg_late
		FROM invoices i JOIN customers c ON c.id = i.customer_id
		WHERE i.status IN ('issued','partially_paid') AND i.total_cents > i.amount_paid_cents`, asOf))
	if err != nil {
		return nil, err
	}
	for _, d := range invs {
		late := 0
		note := "due date"
		if d.AvgLate != nil && *d.AvgLate > 0.5 {
			late = int(*d.AvgLate + 0.5)
			note = "due date plus this customer's average " + itoa(late) + plural(late, " day", " days") + " late"
		}
		late += delayAll + delayFor[d.ContactID]
		expected := d.DueDate.AddDate(0, 0, late)
		overdue := d.DueDate.Before(asOf.AddDate(0, 0, 1))
		if !expected.After(asOf) {
			expected, note = asOf.AddDate(0, 0, 7), "overdue; assumed within 7 days"
		}
		id := d.ID
		f.add(Item{Date: web.D(expected), Label: d.Number + " " + d.Contact, Amount: d.Balance, Layer: "committed", Source: "invoice", SourceID: &id,
			Note: note, Overdue: overdue}, end)
	}

	// 2. Open bills on their due date (overdue bills are assumed paid tomorrow).
	bills, err := database.Collect[openDoc](q.Query(ctx, `
		SELECT b.id, b.number, b.supplier_id AS contact_id, s.name AS contact, b.due_date, b.total_cents - b.amount_paid_cents AS balance, NULL::float AS avg_late
		FROM bills b JOIN suppliers s ON s.id = b.supplier_id
		WHERE b.status IN ('posted','partially_paid') AND b.total_cents > b.amount_paid_cents`))
	if err != nil {
		return nil, err
	}
	for _, d := range bills {
		expected := clampDate(d.DueDate, tomorrow)
		id := d.ID
		f.add(Item{Date: web.D(expected), Label: d.Number + " " + d.Contact, Amount: -d.Balance, Layer: "committed", Source: "bill", SourceID: &id,
			Note: "due date", Overdue: d.DueDate.Before(tomorrow)}, end)
	}

	// 3. Approved purchase orders not yet billed: expected delivery plus the supplier's terms.
	pos, err := database.Collect[openDoc](q.Query(ctx, `
		SELECT po.id, po.number, po.supplier_id AS contact_id, s.name AS contact,
		  (coalesce(po.expected_date, po.order_date + 14) + s.payment_terms_days) AS due_date,
		  round(po.total_cents * coalesce(sum((l.quantity - least(l.quantity_billed, l.quantity)) * l.unit_price_cents) / nullif(sum(l.quantity * l.unit_price_cents), 0), 0))::bigint AS balance,
		  NULL::float AS avg_late
		FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN purchase_order_lines l ON l.purchase_order_id = po.id
		WHERE po.status IN ('approved','partially_received','received')
		GROUP BY po.id, s.name, s.payment_terms_days HAVING sum(l.quantity - least(l.quantity_billed, l.quantity)) > 0`))
	if err != nil {
		return nil, err
	}
	for _, d := range pos {
		if d.Balance <= 0 {
			continue
		}
		id := d.ID
		f.add(Item{Date: web.D(clampDate(d.DueDate, tomorrow)), Label: d.Number + " " + d.Contact + " (not yet billed)", Amount: -d.Balance,
			Layer: "committed", Source: "purchase_order", SourceID: &id, Note: "expected delivery plus supplier terms"}, end)
	}

	// 4. Recurring commitments; outflows follow any cost change in the scenario.
	type rec struct {
		ID        uuid.UUID  `db:"id"`
		Name      string     `db:"name"`
		Direction string     `db:"direction"`
		Amount    int64      `db:"amount_cents"`
		Frequency string     `db:"frequency"`
		Next      time.Time  `db:"next_date"`
		End       *time.Time `db:"end_date"`
	}
	recs, err := database.Collect[rec](q.Query(ctx, `SELECT id, name, direction, amount_cents, frequency, next_date, end_date
		FROM recurring_commitments WHERE is_active`))
	if err != nil {
		return nil, err
	}
	for _, r := range recs {
		amt := r.Amount
		if r.Direction == "outflow" {
			b.RecurringOutPerMonth += monthly(r.Amount, r.Frequency)
			amt = -money.MulDiv(r.Amount, 10000+costBP, 10000)
		}
		id := r.ID
		for d := r.Next; !d.After(end) && (r.End == nil || !d.After(*r.End)); d = step(d, r.Frequency) {
			if d.After(asOf) {
				f.add(Item{Date: web.D(d), Label: r.Name, Amount: amt, Layer: "committed", Source: "recurring", SourceID: &id, Note: r.Frequency}, end)
			}
		}
	}

	// 5. VAT owing at today's balance is paid on the 25th of the next month (estimate).
	var vat int64
	if err := q.QueryRow(ctx, `SELECT coalesce(sum(l.credit_cents - l.debit_cents), 0) FROM journal_lines l JOIN accounts a ON a.id = l.account_id
		JOIN journal_entries e ON e.id = l.journal_entry_id WHERE a.system_key IN ($1, $2) AND e.entry_date <= $3`,
		ledger.KeyVATOutput, ledger.KeyVATInput, asOf).Scan(&vat); err != nil {
		return nil, err
	}
	if vat > 0 {
		due := time.Date(asOf.Year(), asOf.Month(), 25, 0, 0, 0, 0, time.UTC).AddDate(0, 1, 0)
		f.add(Item{Date: web.D(due), Label: "VAT to SARS", Amount: -vat, Layer: "committed", Source: "vat", Note: "current VAT balance; confirm against your VAT period"}, end)
	}

	// 6. Run-rate: trailing operating cash, excluding transfers, opening balances and financing
	// and investing flows. New sales start arriving after the collection period; spending not
	// already covered by recurring commitments starts after the payment period.
	if o.IncludeRunRate {
		var in, out int64
		if err := q.QueryRow(ctx, `
			WITH cash_entries AS (
				SELECT DISTINCT l.journal_entry_id FROM journal_lines l JOIN accounts a ON a.id = l.account_id
				JOIN journal_entries e ON e.id = l.journal_entry_id
				WHERE a.subtype = 'bank' AND e.entry_date > $1::date - $2::int AND e.entry_date <= $1 AND e.source_type <> 'opening_balance')
			SELECT coalesce(sum(greatest(l.credit_cents - l.debit_cents, 0)), 0)::bigint, coalesce(sum(greatest(l.debit_cents - l.credit_cents, 0)), 0)::bigint
			FROM journal_lines l JOIN accounts a ON a.id = l.account_id
			WHERE l.journal_entry_id IN (SELECT journal_entry_id FROM cash_entries) AND a.subtype <> 'bank'
			  AND coalesce(a.cash_flow_category, CASE WHEN a.subtype IN ('fixed_asset','accumulated_depreciation') THEN 'investing'
			      WHEN a.subtype IN ('long_term_liability','equity','retained_earnings') THEN 'financing' ELSE 'operating' END) = 'operating'`,
			asOf, trailing).Scan(&in, &out); err != nil {
			return nil, err
		}
		b.RunRateInPerDay = in / trailing
		recurringPerDay := money.MulDiv(b.RecurringOutPerMonth, 10000, 304375)
		if o := out/trailing - recurringPerDay; o > 0 {
			b.RunRateOutPerDay = o
		}
		inPerDay := money.MulDiv(b.RunRateInPerDay, 10000+revenueBP, 10000)
		outPerDay := money.MulDiv(b.RunRateOutPerDay, 10000+costBP, 10000)
		startIn := asOf.AddDate(0, 0, b.DSODays+delayAll)
		startOut := asOf.AddDate(0, 0, b.DPODays)
		// Weekly buckets keep the item list readable.
		for d := tomorrow; !d.After(end); d = d.AddDate(0, 0, 7) {
			last := d.AddDate(0, 0, 6)
			if last.After(end) {
				last = end
			}
			var inDays, outDays int64
			for x := d; !x.After(last); x = x.AddDate(0, 0, 1) {
				if x.After(startIn) {
					inDays++
				}
				if x.After(startOut) {
					outDays++
				}
			}
			if inDays > 0 && inPerDay > 0 {
				f.add(Item{Date: web.D(last), Label: "Expected receipts from new sales", Amount: inPerDay * inDays, Layer: "run_rate", Source: "run_rate",
					Note: "last 90 days' operating receipts, arriving after the collection period"}, end)
			}
			if outDays > 0 && outPerDay > 0 {
				f.add(Item{Date: web.D(last), Label: "Expected day-to-day spending", Amount: -outPerDay * outDays, Layer: "run_rate", Source: "run_rate",
					Note: "last 90 days' operating payments less recurring commitments"}, end)
			}
		}
	}

	// 7. Scenario one-off and recurring items.
	for _, a := range o.Assumptions {
		if a.Kind != "one_off" && a.Kind != "recurring" || a.AmountCents == nil || a.StartDate == nil {
			continue
		}
		amt := *a.AmountCents
		if a.Direction != nil && *a.Direction == "outflow" {
			amt = -amt
		}
		id := a.ID
		if a.Kind == "one_off" {
			f.add(Item{Date: *a.StartDate, Label: a.Label, Amount: amt, Layer: "scenario", Source: "assumption", SourceID: &id}, end)
			continue
		}
		freq := "monthly"
		if a.Frequency != nil {
			freq = *a.Frequency
		}
		for d := a.StartDate.Time; !d.After(end); d = step(d, freq) {
			if d.After(asOf) {
				f.add(Item{Date: web.D(d), Label: a.Label, Amount: amt, Layer: "scenario", Source: "assumption", SourceID: &id, Note: freq}, end)
			}
		}
	}

	f.roll(asOf, end)
	return f, nil
}

func (f *Forecast) add(it Item, end time.Time) {
	if it.Amount == 0 || it.Date.After(end) {
		return
	}
	f.Items = append(f.Items, it)
}

func (f *Forecast) roll(asOf, end time.Time) {
	sort.SliceStable(f.Items, func(i, j int) bool { return f.Items[i].Date.Before(f.Items[j].Date.Time) })
	byDay := map[string][2]int64{}
	for _, it := range f.Items {
		k := it.Date.Format("2006-01-02")
		v := byDay[k]
		if it.Amount > 0 {
			v[0] += it.Amount
			f.TotalIn += it.Amount
		} else {
			v[1] -= it.Amount
			f.TotalOut -= it.Amount
		}
		byDay[k] = v
	}
	cash := f.Basis.OpeningCash
	f.Lowest, f.LowestDate = cash, web.D(asOf)
	marks := map[int]bool{30: true, 60: true, 90: true, f.Horizon: true}
	for i, d := 1, asOf.AddDate(0, 0, 1); !d.After(end); i, d = i+1, d.AddDate(0, 0, 1) {
		v := byDay[d.Format("2006-01-02")]
		cash += v[0] - v[1]
		f.Days = append(f.Days, Day{Date: web.D(d), In: v[0], Out: v[1], Closing: cash})
		if cash < f.Lowest {
			f.Lowest, f.LowestDate = cash, web.D(d)
		}
		if cash < 0 && f.FirstNegative == nil {
			x := web.D(d)
			f.FirstNegative = &x
		}
		if cash < f.Threshold && f.BelowThreshold == nil {
			x := web.D(d)
			f.BelowThreshold = &x
		}
		if marks[i] {
			f.Checkpoints = append(f.Checkpoints, Checkpoint{Days: i, Date: web.D(d), Closing: cash})
		}
	}
}

func monthly(amount int64, frequency string) int64 {
	switch frequency {
	case "weekly":
		return money.MulDiv(amount, 52, 12)
	case "quarterly":
		return money.MulDiv(amount, 1, 3)
	case "annually":
		return money.MulDiv(amount, 1, 12)
	}
	return amount
}

func deref(p *int64) int64 {
	if p == nil {
		return 0
	}
	return *p
}

func itoa(n int) string { return strconv.Itoa(n) }

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}
