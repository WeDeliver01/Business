package tests

import (
	"net/url"
	"testing"
	"time"

	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

// TestDashboardDrillsReproduceFigures follows every invoice and bill drill on the dashboard and
// checks that the listed documents add up to the figure that linked to them.
func TestDashboardDrillsReproduceFigures(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Drill Co", true)
	sales, cos := c.Account("4000"), c.Account("5000")
	sast := time.FixedZone("SAST", 2*3600)
	day := func(offset int) string { return time.Now().In(sast).AddDate(0, 0, offset).Format("2006-01-02") }

	cust, sup := customer(t, c, "Harbour Foods"), supplier(t, c, "Coastal Supply")
	invoice := func(issue, due int, cents int64) {
		c.Must(201, "POST", c.B("/invoices"), map[string]any{"customer_id": cust, "issue_date": day(issue), "due_date": day(due), "issue": true,
			"lines": []map[string]any{{"description": "Catering", "quantity": "1", "unit_price_cents": cents, "account_id": sales}}}, nil)
	}
	bill := func(ref string, issue, due int, cents int64) {
		c.Must(201, "POST", c.B("/bills"), map[string]any{"supplier_id": sup, "supplier_reference": ref, "bill_date": day(issue), "due_date": day(due),
			"post": true, "lines": []map[string]any{{"description": "Produce", "quantity": "1", "unit_price_cents": cents, "account_id": cos}}}, nil)
	}
	invoice(-60, -30, 200000)      // overdue
	invoice(-40, -10, 50000)       // overdue
	invoice(-5, 25, 80000)         // current
	bill("CS-1", -50, -20, 120000) // overdue
	bill("CS-2", -10, 3, 40000)    // due within 7 days
	bill("CS-3", -2, 28, 70000)    // later

	type drill struct {
		Kind   string            `json:"kind"`
		Params map[string]string `json:"params"`
	}
	var d struct {
		Metrics []struct {
			Key   string `json:"key"`
			Value *int64 `json:"value"`
			Drill *drill `json:"drill"`
		} `json:"metrics"`
		Alerts []struct {
			Code  string `json:"code"`
			Drill *drill `json:"drill"`
		} `json:"alerts"`
	}
	c.Must(200, "GET", c.B("/dashboard"), nil, &d)

	sum := func(dr *drill) int64 {
		path := map[string]string{"invoices": "/invoices", "bills": "/bills"}[dr.Kind]
		q := url.Values{}
		for k, v := range dr.Params {
			q.Set(k, v)
		}
		var list struct {
			Data []struct {
				Balance int64 `json:"balance_cents"`
			} `json:"data"`
		}
		c.Must(200, "GET", c.B(path+"?"+q.Encode()), nil, &list)
		var s int64
		for _, x := range list.Data {
			s += x.Balance
		}
		return s
	}

	want := map[string]int64{"receivables_overdue": 287500, "payables_due_7": 46000}
	checked := 0
	for _, m := range d.Metrics {
		if m.Drill == nil || (m.Drill.Kind != "invoices" && m.Drill.Kind != "bills") {
			continue
		}
		if m.Value == nil {
			t.Fatalf("%s has no value", m.Key)
		}
		if got := sum(m.Drill); got != *m.Value {
			t.Errorf("%s: figure %d, drill lists %d (%+v)", m.Key, *m.Value, got, m.Drill)
		}
		if w, ok := want[m.Key]; ok && *m.Value != w {
			t.Errorf("%s = %d, want %d", m.Key, *m.Value, w)
		}
		checked++
	}
	if checked < 2 {
		t.Fatalf("expected the overdue receivables and payables-due metrics to drill into documents, checked %d", checked)
	}
	for _, a := range d.Alerts {
		if a.Code == "overdue_bills" && sum(a.Drill) != 138000 {
			t.Errorf("overdue bills alert drills to %d, want 138000", sum(a.Drill))
		}
	}
}
