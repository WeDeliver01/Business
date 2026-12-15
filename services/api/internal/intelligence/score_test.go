package intelligence

import "testing"

func TestVariationBP(t *testing.T) {
	cases := []struct {
		months []int64
		want   int64
		ok     bool
	}{
		{[]int64{100, 100, 100}, 0, true},
		{[]int64{50, 150}, 5000, true}, // stddev 50 over mean 100
		{[]int64{0, 0}, 0, false},
		{[]int64{-10, 5}, 0, false},
		{[]int64{1_000_000_00, 1_200_000_00, 800_000_00, 1_000_000_00}, 1414, true}, // sqrt(2)/10
	}
	for _, c := range cases {
		got, ok := VariationBP(c.months)
		if got != c.want || ok != c.ok {
			t.Errorf("VariationBP(%v) = %d %v, want %d %v", c.months, got, ok, c.want, c.ok)
		}
	}
}

func TestRules(t *testing.T) {
	if s := RevenueScore([]int64{100, 100, 100, 100}); s != 100 {
		t.Errorf("steady revenue scores %d", s)
	}
	if s := RevenueScore([]int64{100, 100, 0, 100}); s >= 75 {
		t.Errorf("a month without revenue should cost points, got %d", s)
	}
	if s := ProfitScore(1000); s != 100 {
		t.Errorf("10%% margin scores %d", s)
	}
	if s := ProfitScore(-500); s != 50 {
		t.Errorf("-5%% margin scores %d, want 50", s)
	}
	if s := ProfitScore(-5000); s != 0 {
		t.Errorf("deep loss scores %d", s)
	}
	cr, de := int64(15000), int64(10000)
	if s := DebtScore(&cr, &de, 1); s != 100 {
		t.Errorf("healthy balance sheet scores %d", s)
	}
	if s := DebtScore(&cr, &de, -1); s != 60 {
		t.Errorf("negative equity keeps only liquidity points, got %d", s)
	}
	if s := ReceivablesScore(3000); s != 50 {
		t.Errorf("30%% over 90 days scores %d, want 50", s)
	}
	if s := CashFlowScore([]int64{1, -1, 1}, -1); s != 80 {
		t.Errorf("two of three positive months and growing cash scores %d, want 80", s)
	}
	if s := CompletenessScore(12, 9500); s != 100 {
		t.Errorf("complete records score %d", s)
	}
	if s := CompletenessScore(6, -1); s != 25 {
		t.Errorf("six months, no statements score %d", s)
	}
}

func TestCombine(t *testing.T) {
	m := &Model{Version: 1, MinCoverage: 60, Weights: map[string]int{CatRevenue: 20, CatCashFlow: 25, CatProfit: 20, CatDebt: 15, CatReceivables: 10, CatCompleteness: 10},
		Bands: []Band{{80, "strong", "Strong"}, {45, "attention", "Attention"}, {0, "concern", "Concern"}}}
	if errs := m.Validate(); len(errs) > 0 {
		t.Fatal(errs)
	}
	v := func(n int) *int { return &n }
	cats := []CategoryScore{{Key: CatRevenue, Score: v(100)}, {Key: CatCashFlow, Score: v(50)}, {Key: CatProfit, Score: v(100)},
		{Key: CatDebt, Score: nil}, {Key: CatReceivables, Score: nil}, {Key: CatCompleteness, Score: v(0)}}
	score, coverage, band := Combine(m, cats)
	// (20*100 + 25*50 + 20*100 + 10*0) / 75 = 5250/75 = 70
	if score == nil || *score != 70 || coverage != 75 || band.Key != "attention" {
		t.Fatalf("got %v %d %v", score, coverage, band)
	}
	cats = []CategoryScore{{Key: CatRevenue, Score: v(100)}, {Key: CatCompleteness, Score: v(100)}}
	if score, _, band := Combine(m, cats); score != nil || band.Key != "insufficient_data" {
		t.Fatalf("30%% coverage must not produce a score, got %v %v", score, band)
	}
	bad := *m
	bad.Weights = map[string]int{CatRevenue: 50, CatCashFlow: 25, CatProfit: 20, CatDebt: 15, CatReceivables: 10, CatCompleteness: 10}
	if errs := bad.Validate(); errs["weights"] == "" {
		t.Fatal("weights over 100 must be refused")
	}
}
