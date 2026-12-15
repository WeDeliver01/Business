package tests

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

type metric struct {
	Key          string  `json:"key"`
	Unit         string  `json:"unit"`
	Value        *int64  `json:"value"`
	Missing      string  `json:"missing"`
	Source       string  `json:"source"`
	Methodology  string  `json:"methodology"`
	Verification string  `json:"verification"`
	UpdatedAt    *string `json:"updated_at"`
	Period       struct {
		From string `json:"from"`
		To   string `json:"to"`
	} `json:"period"`
	Completeness struct {
		Percent int `json:"percent"`
	} `json:"completeness"`
}

type summaryOut struct {
	Groups []struct {
		Key     string   `json:"key"`
		Metrics []metric `json:"metrics"`
	} `json:"groups"`
	Months []struct {
		Revenue int64 `json:"revenue_cents"`
	} `json:"months"`
	DataQuality struct {
		Verification string `json:"verification"`
		BankFeeds    string `json:"bank_feeds"`
	} `json:"data_quality"`
}

func (s summaryOut) metric(key string) metric {
	for _, g := range s.Groups {
		for _, m := range g.Metrics {
			if m.Key == key {
				return m
			}
		}
	}
	return metric{Key: "missing"}
}

type healthOut struct {
	Score          *int   `json:"score"`
	Classification string `json:"classification"`
	Coverage       int    `json:"coverage"`
	ModelVersion   int    `json:"model_version"`
	Disclaimer     string `json:"disclaimer"`
	Categories     []struct {
		Key    string `json:"key"`
		Weight int    `json:"weight"`
		Score  *int   `json:"score"`
		Status string `json:"status"`
	} `json:"categories"`
}

// With no records, every figure is null with a reason: nothing is filled in with zero, and the
// health score says there is not enough data instead of scoring the business badly.
func TestIntelligenceWithoutRecords(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Empty Co", false)
	var s summaryOut
	c.Must(200, "GET", c.B("/financial-summary"), nil, &s)
	for _, key := range []string{"annual_revenue", "net_margin", "operating_cash_flow", "revenue_growth", "cash_runway", "days_to_collect"} {
		m := s.metric(key)
		if m.Key == "missing" || m.Value != nil || m.Missing == "" || m.Verification != "unverified" {
			t.Fatalf("%s: %+v", key, m)
		}
	}
	var h healthOut
	c.Must(200, "GET", c.B("/financial-health"), nil, &h)
	if h.Score != nil || h.Classification != "insufficient_data" || h.Disclaimer == "" || len(h.Categories) != 6 || h.ModelVersion != 1 {
		t.Fatalf("health without records: %+v", h)
	}
	var r struct {
		Items []struct {
			Key, Status string
		} `json:"items"`
		Complete int `json:"complete"`
		Total    int `json:"total"`
	}
	c.Must(200, "GET", c.B("/funding-readiness"), nil, &r)
	if r.Total != 9 || r.Complete != 0 {
		t.Fatalf("readiness: %+v", r)
	}
	wantCode(t, c, "GET", c.B("/financial-health?as_of=2999-01-01"), nil, 422, "validation_failed")
}

// The engine's figures are the statements' figures: monthly revenue, net margin and operating
// cash flow agree with the reports for the same period, and weights and coverage add up.
func TestIntelligenceAgreesWithReports(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Metrics Co", true)
	march(t, c)
	other := env.Signup("Stranger Co", false)

	var s summaryOut
	c.Must(200, "GET", c.B("/financial-summary?as_of=2026-04-15"), nil, &s)
	var pl struct {
		Revenue struct {
			TotalCents int64 `json:"total_cents"`
		} `json:"revenue"`
		NetMarginBP *int64 `json:"net_margin_bp"`
	}
	c.Must(200, "GET", c.B("/reports/profit-and-loss?from=2026-03-01&to=2026-03-31"), nil, &pl)
	var cf struct {
		Operating struct {
			TotalCents int64 `json:"total_cents"`
		} `json:"operating"`
	}
	c.Must(200, "GET", c.B("/reports/cash-flow?from=2026-03-01&to=2026-03-31"), nil, &cf)

	if len(s.Months) != 1 || s.Months[0].Revenue != pl.Revenue.TotalCents || pl.Revenue.TotalCents == 0 {
		t.Fatalf("months %+v, P&L revenue %d", s.Months, pl.Revenue.TotalCents)
	}
	annual := s.metric("annual_revenue")
	if annual.Value == nil || *annual.Value != pl.Revenue.TotalCents || annual.Period.From != "2026-03-01" || annual.Period.To != "2026-03-31" ||
		annual.Source == "" || annual.Methodology == "" || annual.UpdatedAt == nil || annual.Completeness.Percent != 100 {
		t.Fatalf("annual revenue: %+v", annual)
	}
	nm := s.metric("net_margin")
	if nm.Value == nil || pl.NetMarginBP == nil || *nm.Value != *pl.NetMarginBP {
		t.Fatalf("net margin %+v vs %v", nm, pl.NetMarginBP)
	}
	op := s.metric("operating_cash_flow")
	if op.Value == nil || *op.Value != cf.Operating.TotalCents {
		t.Fatalf("operating cash flow %+v vs %d", op, cf.Operating.TotalCents)
	}
	// No bank statements imported: nothing is described as better than entered by the business.
	if s.DataQuality.BankFeeds != "not_available" || (s.DataQuality.Verification != "user_supplied" && s.DataQuality.Verification != "unverified") {
		t.Fatalf("data quality: %+v", s.DataQuality)
	}
	for _, g := range s.Groups {
		for _, m := range g.Metrics {
			if m.Verification == "bank_connected" || m.Verification == "independently_verified" {
				t.Fatalf("%s claims %s", m.Key, m.Verification)
			}
		}
	}

	var h healthOut
	c.Must(200, "GET", c.B("/financial-health?as_of=2026-04-15"), nil, &h)
	weights, covered := 0, 0
	for _, cat := range h.Categories {
		weights += cat.Weight
		if cat.Score != nil {
			covered += cat.Weight
		}
	}
	if weights != 100 || covered != h.Coverage {
		t.Fatalf("weights %d, coverage %d vs %d", weights, covered, h.Coverage)
	}
	// One month of records cannot support most categories, so there is no score.
	if h.Coverage >= 60 && h.Score == nil || h.Coverage < 60 && (h.Score != nil || h.Classification != "insufficient_data") {
		t.Fatalf("score with coverage %d: %+v", h.Coverage, h)
	}

	// Snapshots are stored as calculated and belong to the business.
	var stored struct {
		ID                 string `json:"id"`
		CalculationVersion string `json:"calculation_version"`
	}
	c.Must(201, "POST", c.B("/financial-health/assessments?as_of=2026-04-15"), nil, &stored)
	if stored.CalculationVersion != "fi-1" {
		t.Fatalf("stored: %+v", stored)
	}
	if got := other.Do("GET", other.B("/financial-health/assessments/"+stored.ID), nil, nil); got != 404 {
		t.Fatalf("another business reading an assessment: %d", got)
	}
	viewer := env.Invite(c, "Vic Viewer", "viewer")
	viewer.Must(200, "GET", c.B("/financial-health"), nil, nil)
	wantCode(t, viewer, "POST", c.B("/financial-health/assessments"), nil, 403, "forbidden")
	employee := env.Invite(c, "Emma Employee", "employee")
	wantCode(t, employee, "GET", c.B("/financial-summary"), nil, 403, "forbidden")

	// The tables hold to tenant isolation without the application's filters.
	ctx := context.Background()
	scope := scopeOf(t, env, other)
	err := env.DB.Tx(ctx, scope, func(tx pgx.Tx) error {
		for _, table := range []string{"financial_health_assessments", "funding_interests", "funding_interest_events", "data_sharing_authorisations", "data_disclosure_logs"} {
			var n int
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM `+table).Scan(&n); err != nil || n != 0 {
				t.Fatalf("%s visible to another business: %d %v", table, n, err)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}

// The console manages the score model: a draft must weight every category to 100, and once
// active it cannot change; a new version replaces it.
func TestScoreModels(t *testing.T) {
	env := testkit.New(t)
	admin := consoleAdmin(t, env, "models@example.co.za")
	bad := map[string]any{"weights": map[string]int{"revenue_consistency": 50}, "bands": []map[string]any{{"min": 0, "key": "x", "label": "X"}}, "min_coverage": 60, "notes": "test"}
	wantCode(t, admin, "POST", "/api/v1/admin/governance/score-models", bad, 422, "validation_failed")
	good := map[string]any{"weights": map[string]int{"revenue_consistency": 15, "cash_flow_stability": 30, "profitability": 20, "debt_exposure": 15,
		"receivables": 10, "record_completeness": 10}, "bands": []map[string]any{{"min": 70, "key": "strong", "label": "Strong"}, {"min": 0, "key": "watch", "label": "Watch"}},
		"min_coverage": 50, "notes": "Reviewed with the credit specialist."}
	var m struct {
		Version int    `json:"version"`
		Status  string `json:"status"`
	}
	admin.Must(201, "POST", "/api/v1/admin/governance/score-models", good, &m)
	if m.Version != 2 || m.Status != "draft" {
		t.Fatalf("draft: %+v", m)
	}
	admin.Must(200, "POST", "/api/v1/admin/governance/score-models/2/activate", map[string]any{}, &m)
	wantCode(t, admin, "POST", "/api/v1/admin/governance/score-models/1/activate", map[string]any{}, 409, "not_draft")
	c := env.Signup("Model Co", false)
	var h healthOut
	c.Must(200, "GET", c.B("/financial-health"), nil, &h)
	if h.ModelVersion != 2 {
		t.Fatalf("model in use: %d", h.ModelVersion)
	}
}
