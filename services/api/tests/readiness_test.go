package tests

import (
	"testing"
	"time"

	"github.com/wedeliver01/business-os/services/api/internal/readiness"
	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

func TestVATThresholdFollowsTheLaw(t *testing.T) {
	if readiness.VATThresholdCents(time.Date(2026, 3, 31, 0, 0, 0, 0, time.UTC)) != 100_000_000 ||
		readiness.VATThresholdCents(time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC)) != 230_000_000 {
		t.Fatal("threshold is R1m before 1 April 2026 and R2.3m from then")
	}
}

func TestReadinessScoreAndPack(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Ready Co", true)
	march(t, c)

	type check struct {
		Key, Status string
		Points      int `json:"points"`
		MaxPoints   int `json:"max_points"`
	}
	var a struct {
		Score      int     `json:"score"`
		Grade      string  `json:"grade"`
		Checks     []check `json:"checks"`
		NextSteps  []check `json:"next_steps"`
		Categories []struct {
			Points    int `json:"points"`
			MaxPoints int `json:"max_points"`
		} `json:"categories"`
	}
	c.Must(200, "GET", c.B("/readiness?as_of=2026-04-30"), nil, &a)
	if len(a.Checks) != 17 || len(a.Categories) != 4 || a.Score < 0 || a.Score > 100 || a.Grade == "" {
		t.Fatalf("assessment: %+v", a)
	}
	got, max := 0, 0
	status := map[string]string{}
	for _, ch := range a.Checks {
		got, max = got+ch.Points, max+ch.MaxPoints
		status[ch.Key] = ch.Status
	}
	if a.Score != got*100/max {
		t.Fatalf("score %d does not follow from points %d/%d", a.Score, got, max)
	}
	// Facts from the March scenario: debtors agree with the ledger, the business made a profit,
	// nothing was imported from the bank, and there is no forecast yet.
	if status["control_accounts"] != "pass" || status["profitable"] != "pass" || status["bank_reconciled"] != "fail" || status["forecast"] != "fail" {
		t.Fatalf("statuses: %+v", status)
	}
	for i := 1; i < len(a.NextSteps); i++ {
		if a.NextSteps[i].MaxPoints-a.NextSteps[i].Points > a.NextSteps[i-1].MaxPoints-a.NextSteps[i-1].Points {
			t.Fatal("next steps must lead with the largest gain")
		}
	}

	var stored struct {
		ID    string `json:"id"`
		Score int    `json:"score"`
	}
	c.Must(201, "POST", c.B("/readiness/assessments"), nil, &stored)
	var hist struct{ Data []any }
	c.Must(200, "GET", c.B("/readiness/assessments"), nil, &hist)
	if stored.ID == "" || len(hist.Data) != 1 {
		t.Fatal("assessment not stored")
	}

	var pack struct {
		BalanceSheet struct {
			Balanced bool `json:"balanced"`
		} `json:"balance_sheet"`
		ProfitAndLoss struct {
			NetProfit int64 `json:"net_profit_cents"`
		} `json:"profit_and_loss_12_months"`
		CashFlow struct {
			Reconciles bool `json:"reconciles"`
		} `json:"cash_flow_12_months"`
		Business map[string]any `json:"business"`
	}
	c.Must(200, "GET", c.B("/readiness/pack?as_of=2026-04-30"), nil, &pack)
	if !pack.BalanceSheet.Balanced || pack.ProfitAndLoss.NetProfit != 900000 || !pack.CashFlow.Reconciles || pack.Business["legal_name"] != "Ready Co (Pty) Ltd" {
		t.Fatalf("pack: %+v", pack)
	}
}
