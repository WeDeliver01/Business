package tests

import (
	"testing"
	"time"

	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

type moneySummary struct {
	Available   int64 `json:"available_cents"`
	Savings     int64 `json:"savings_cents"`
	Investments int64 `json:"investments_cents"`
	CardsOwed   int64 `json:"cards_owed_cents"`
	Net         int64 `json:"net_cents"`
	ReceivedM   int64 `json:"received_month_cents"`
	EarnedM     int64 `json:"earned_month_cents"`
	Accounts    []struct {
		ID           string `json:"id"`
		AccountType  string `json:"account_type"`
		BalanceCents int64  `json:"balance_cents"`
	} `json:"accounts"`
	Sources []struct {
		Name       string `json:"name"`
		MonthCents int64  `json:"month_cents"`
	} `json:"sources"`
	Recent []struct {
		Kind        string  `json:"kind"`
		From        *string `json:"from"`
		Source      *string `json:"source"`
		AmountCents int64   `json:"amount_cents"`
	} `json:"recent_receipts"`
}

func money(t *testing.T, c *testkit.Client) moneySummary {
	t.Helper()
	var s moneySummary
	c.Must(200, "GET", c.B("/money"), nil, &s)
	return s
}

func dashboardCash(t *testing.T, c *testkit.Client) int64 {
	t.Helper()
	var d struct {
		Metrics []struct {
			Key   string `json:"key"`
			Value *int64 `json:"value"`
		} `json:"metrics"`
	}
	c.Must(200, "GET", c.B("/dashboard"), nil, &d)
	for _, m := range d.Metrics {
		if m.Key == "cash" && m.Value != nil {
			return *m.Value
		}
	}
	t.Fatal("no cash metric")
	return 0
}

// An owner with no statements to import enters balances, income and movements by hand, and every
// figure agrees with the ledger: investments are counted as money but not as cash in bank.
func TestManualMoneyEntry(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Hand Kept Books", false)
	today := time.Now().UTC().Format("2006-01-02")
	acct := func(name, typ string, opening int64) string {
		var a struct{ ID string }
		c.Must(201, "POST", c.B("/bank-accounts"), map[string]any{"name": name, "account_type": typ, "opening_balance_cents": opening, "opening_balance_date": today}, &a)
		return a.ID
	}
	cheque := acct("Cheque", "current", 1000000)
	savings := acct("Savings", "savings", 500000)
	invest := acct("Unit trust", "investment", 2000000)
	acct("Till", "cash", 50000)
	acct("Credit card", "credit_card", -150000) // R1 500 owed

	s := money(t, c)
	if s.Available != 1050000 || s.Savings != 500000 || s.Investments != 2000000 || s.CardsOwed != 150000 || s.Net != 3400000 {
		t.Fatalf("opening position: %+v", s)
	}
	if cash := dashboardCash(t, c); cash != 1550000 {
		t.Fatalf("cash in bank should hold current, cash and savings but not investments: got %d", cash)
	}

	// A new income source, then income recorded against it.
	var src struct {
		AccountID string `json:"account_id"`
		Code      string `json:"code"`
	}
	c.Must(201, "POST", c.B("/money/income-sources"), map[string]any{"name": "Consulting"}, &src)
	if src.Code < "4100" || src.Code > "4499" {
		t.Fatalf("trading income code out of range: %s", src.Code)
	}
	c.Must(422, "POST", c.B("/money/income-sources"), map[string]any{"name": "consulting"}, nil)
	c.Must(201, "POST", c.B("/transactions"), map[string]any{"kind": "income", "txn_date": today, "bank_account_id": cheque, "account_id": src.AccountID,
		"description": "Strategy workshop", "contact_name": "Acme Holdings", "total_cents": 250000}, nil)
	s = money(t, c)
	if s.ReceivedM != 250000 || s.EarnedM != 250000 || s.Available != 1300000 {
		t.Fatalf("after income: %+v", s)
	}
	if len(s.Recent) == 0 || s.Recent[0].From == nil || *s.Recent[0].From != "Acme Holdings" || s.Recent[0].Source == nil || *s.Recent[0].Source != "Consulting" {
		t.Fatalf("recent receipt: %+v", s.Recent)
	}
	found := false
	for _, x := range s.Sources {
		found = found || (x.Name == "Consulting" && x.MonthCents == 250000)
	}
	if !found {
		t.Fatalf("Consulting not in sources: %+v", s.Sources)
	}

	// Moving money changes where it sits, not what was earned.
	c.Must(201, "POST", c.B("/money/transfers"), map[string]any{"date": today, "from_account_id": cheque, "to_account_id": savings, "amount_cents": 100000}, nil)
	c.Must(422, "POST", c.B("/money/transfers"), map[string]any{"date": today, "from_account_id": cheque, "to_account_id": cheque, "amount_cents": 100000}, nil)
	s = money(t, c)
	if s.Available != 1200000 || s.Savings != 600000 || s.EarnedM != 250000 {
		t.Fatalf("after transfer: %+v", s)
	}

	// Putting cash into an investment is an investing outflow, not an operating one.
	c.Must(201, "POST", c.B("/money/transfers"), map[string]any{"date": today, "from_account_id": cheque, "to_account_id": invest, "amount_cents": 50000}, nil)
	var cf struct {
		Operating struct {
			Total int64 `json:"total_cents"`
		} `json:"operating"`
		Investing struct {
			Total int64 `json:"total_cents"`
		} `json:"investing"`
	}
	c.Must(200, "GET", c.B("/reports/cash-flow?from="+today+"&to="+today), nil, &cf)
	if cf.Investing.Total != -50000 || cf.Operating.Total != 250000 {
		t.Fatalf("cash flow: investing %d (want -50000), operating %d (want 250000)", cf.Investing.Total, cf.Operating.Total)
	}
	c.Must(201, "POST", c.B("/money/transfers"), map[string]any{"date": today, "from_account_id": invest, "to_account_id": cheque, "amount_cents": 50000}, nil)

	// Bringing balances up to date posts only the difference, to the right account.
	var upd struct {
		AmountCents int64  `json:"amount_cents"`
		Counter     string `json:"counter_account_name"`
	}
	c.Must(201, "POST", c.B("/money/balance-updates"), map[string]any{"account_id": invest, "date": today, "balance_cents": 2100000, "reason": "investment_return"}, &upd)
	if upd.AmountCents != 100000 || upd.Counter != "Investment gains and losses" {
		t.Fatalf("investment update: %+v", upd)
	}
	c.Must(422, "POST", c.B("/money/balance-updates"), map[string]any{"account_id": savings, "date": today, "balance_cents": 590000, "reason": "interest"}, nil)
	c.Must(201, "POST", c.B("/money/balance-updates"), map[string]any{"account_id": savings, "date": today, "balance_cents": 590000, "reason": "fees"}, nil)
	c.Must(422, "POST", c.B("/money/balance-updates"), map[string]any{"account_id": savings, "date": today, "balance_cents": 590000, "reason": "correction"}, nil)
	s = money(t, c)
	if s.Investments != 2100000 || s.Savings != 590000 || s.Net != 1200000+590000+2100000-150000 {
		t.Fatalf("after updates: %+v", s)
	}
	if s.EarnedM != 350000 {
		t.Fatalf("earned should include the investment return: %d", s.EarnedM)
	}

	// A viewer can see the money page but cannot move money.
	viewer := env.Invite(c, "Vee Viewer", "viewer")
	viewer.Must(403, "POST", viewer.B("/money/transfers"), map[string]any{"date": today, "from_account_id": cheque, "to_account_id": savings, "amount_cents": 100}, nil)
}
