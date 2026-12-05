package tests

import (
	"testing"

	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

type forecast struct {
	Basis struct {
		Opening   int64 `json:"opening_cash_cents"`
		DSO       int   `json:"collection_days"`
		InPerDay  int64 `json:"run_rate_in_per_day_cents"`
		OutPerDay int64 `json:"run_rate_out_per_day_cents"`
	} `json:"basis"`
	Items []struct {
		Date   string `json:"date"`
		Source string `json:"source"`
		Amount int64  `json:"amount_cents"`
	} `json:"items"`
	Checkpoints []struct {
		Days    int   `json:"days"`
		Closing int64 `json:"closing_cents"`
	} `json:"checkpoints"`
	FirstNegative *string `json:"first_negative_date"`
	Days          []any   `json:"days"`
}

func (f forecast) at(days int) int64 {
	for _, c := range f.Checkpoints {
		if c.Days == days {
			return c.Closing
		}
	}
	return -1
}

func TestCashForecastAndScenarios(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Forecast Co", true)
	_, custB, _ := march(t, c)
	c.Must(201, "POST", c.B("/recurring-commitments"), map[string]any{"name": "Rent", "direction": "outflow", "amount_cents": 230000,
		"frequency": "monthly", "next_date": "2026-04-20"}, nil)

	// Committed only: B's invoice on its due date, rent, and the VAT balance on 25 April.
	var f forecast
	c.Must(200, "GET", c.B("/forecast?as_of=2026-03-31&horizon=90&run_rate=false"), nil, &f)
	if f.Basis.Opening != 5575000 || len(f.Days) != 90 {
		t.Fatalf("basis: %+v days %d", f.Basis, len(f.Days))
	}
	if got := f.at(30); got != 5575000+460000-230000-135000 {
		t.Fatalf("30-day closing %d: %+v", got, f.Items)
	}
	if got := f.at(90); got != 5575000+460000-3*230000-135000 {
		t.Fatalf("90-day closing %d", got)
	}

	// Run-rate basis: A paid 10 days after issue; 90 days of receipts were 11 500.00.
	c.Must(200, "GET", c.B("/forecast?as_of=2026-03-31&horizon=30"), nil, &f)
	if f.Basis.DSO != 10 || f.Basis.InPerDay != 1150000/90 || f.Basis.OutPerDay != 0 {
		t.Fatalf("run-rate basis: %+v", f.Basis)
	}

	var sc struct {
		ID string `json:"id"`
	}
	c.Must(201, "POST", c.B("/forecast/scenarios"), map[string]any{"name": "Slow payer and equipment", "assumptions": []map[string]any{
		{"kind": "payment_delay", "label": "Bright Studio pays a month late", "delay_days": 30, "customer_id": custB},
		{"kind": "one_off", "label": "New oven", "amount_cents": 6000000, "direction": "outflow", "start_date": "2026-04-15"},
	}}, &sc)
	c.Must(422, "POST", c.B("/forecast/scenarios"), map[string]any{"name": "Bad", "assumptions": []map[string]any{{"kind": "one_off", "label": "x"}}}, nil)

	c.Must(200, "GET", c.B("/forecast?as_of=2026-03-31&horizon=90&run_rate=false&scenario_id="+sc.ID), nil, &f)
	if f.FirstNegative == nil || *f.FirstNegative != "2026-04-15" {
		t.Fatalf("the oven should take cash below zero on 15 April: %v", f.FirstNegative)
	}
	if got := f.at(30); got != 5575000-6000000-230000-135000 {
		t.Fatalf("scenario 30-day closing %d", got)
	}

	var cmp struct {
		Data []struct {
			Name   string `json:"name"`
			Lowest int64  `json:"lowest_cents"`
		}
	}
	c.Must(200, "GET", c.B("/forecast/compare?as_of=2026-03-31&run_rate=false&scenario_ids="+sc.ID), nil, &cmp)
	if len(cmp.Data) != 2 || cmp.Data[0].Name != "Baseline" || cmp.Data[1].Lowest >= cmp.Data[0].Lowest {
		t.Fatalf("compare: %+v", cmp)
	}

	// Snapshots are scored against the ledger once their target date has passed.
	c.Must(201, "POST", c.B("/forecast/snapshots?as_of=2026-03-31"), nil, nil)
	var acc struct {
		Rows []struct {
			Actual    int64 `json:"actual_cents"`
			Predicted int64 `json:"predicted_cents"`
		} `json:"rows"`
		ByHorizon map[string]*int64 `json:"mean_absolute_error_bp_by_horizon"`
	}
	c.Must(200, "GET", c.B("/forecast/accuracy"), nil, &acc)
	if len(acc.Rows) != 3 || acc.Rows[0].Actual != 5575000 || acc.ByHorizon["30"] == nil {
		t.Fatalf("accuracy: %+v", acc)
	}
	c.Must(204, "DELETE", c.B("/forecast/scenarios/"+sc.ID), nil, nil)
	c.Must(404, "GET", c.B("/forecast/scenarios/"+sc.ID), nil, nil)
}
