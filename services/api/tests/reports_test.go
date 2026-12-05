package tests

import (
	"testing"

	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

// march builds one month of trading for a VAT-registered business whose year ends in February:
//
//	opening bank 50 000.00 (28 Feb)
//	invoice A 10 000.00 + VAT, project tagged (5 Mar), paid in full (15 Mar)
//	invoice B  4 000.00 + VAT, due 9 Apr, unpaid
//	bill for cost of sales 3 000.00 + VAT (6 Mar), paid (18 Mar)
//	rent 2 300.00 incl. VAT straight from the bank (20 Mar)
func march(t *testing.T, c *testkit.Client) (custA, custB, project string) {
	t.Helper()
	sales, cos, rent := c.Account("4000"), c.Account("5000"), c.Account("6500")
	custA, custB = customer(t, c, "Anchor Retail"), customer(t, c, "Bright Studio")
	sup := supplier(t, c, "Wholesale Partners")
	var proj idOnly
	c.Must(201, "POST", c.B("/projects"), map[string]any{"name": "Store fit-out", "customer_id": custA}, &proj)
	var bank idOnly
	c.Must(201, "POST", c.B("/bank-accounts"), map[string]any{"name": "Cheque", "opening_balance_cents": 5000000, "opening_balance_date": "2026-02-28"}, &bank)

	var invA, invB invoice
	c.Must(201, "POST", c.B("/invoices"), map[string]any{"customer_id": custA, "issue_date": "2026-03-05", "issue": true, "lines": []map[string]any{
		{"description": "Fit-out", "quantity": "1", "unit_price_cents": 1000000, "account_id": sales, "project_id": proj.ID}}}, &invA)
	c.Must(201, "POST", c.B("/invoices"), map[string]any{"customer_id": custB, "issue_date": "2026-03-10", "due_date": "2026-04-09", "issue": true,
		"lines": []map[string]any{{"description": "Design", "quantity": "4", "unit_price_cents": 100000, "account_id": sales}}}, &invB)
	var bill idOnly
	c.Must(201, "POST", c.B("/bills"), map[string]any{"supplier_id": sup, "supplier_reference": "WP-1001", "bill_date": "2026-03-06", "due_date": "2026-03-20",
		"post": true, "lines": []map[string]any{{"description": "Stock", "quantity": "1", "unit_price_cents": 300000, "account_id": cos}}}, &bill)
	c.Must(201, "POST", c.B("/payments"), map[string]any{"direction": "received", "payment_date": "2026-03-15", "bank_account_id": bank.ID,
		"customer_id": custA, "amount_cents": 1150000, "allocations": []map[string]any{{"invoice_id": invA.ID, "amount_cents": 1150000}}}, nil)
	c.Must(201, "POST", c.B("/payments"), map[string]any{"direction": "made", "payment_date": "2026-03-18", "bank_account_id": bank.ID,
		"supplier_id": sup, "amount_cents": 345000, "allocations": []map[string]any{{"bill_id": bill.ID, "amount_cents": 345000}}}, nil)
	c.Must(201, "POST", c.B("/transactions"), map[string]any{"kind": "expense", "txn_date": "2026-03-20", "bank_account_id": bank.ID,
		"account_id": rent, "description": "March rent", "total_cents": 230000}, nil)
	return custA, custB, proj.ID
}

type section struct {
	TotalCents int64 `json:"total_cents"`
	Lines      []struct {
		Name        string `json:"name"`
		AmountCents int64  `json:"amount_cents"`
		Drill       *struct {
			Kind   string            `json:"kind"`
			Params map[string]string `json:"params"`
		} `json:"drill"`
	} `json:"lines"`
}

func TestFinancialStatementsAgreeWithLedger(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Statements Co", true)
	custA, custB, project := march(t, c)
	q := "?from=2026-03-01&to=2026-03-31"

	var tb struct {
		Balanced    bool  `json:"balanced"`
		TotalDebit  int64 `json:"total_debit_cents"`
		TotalCredit int64 `json:"total_credit_cents"`
	}
	c.Must(200, "GET", c.B("/reports/trial-balance?as_of=2026-03-31"), nil, &tb)
	if !tb.Balanced || tb.TotalDebit == 0 {
		t.Fatalf("trial balance: %+v", tb)
	}

	var pl struct {
		Revenue           section `json:"revenue"`
		CostOfSales       section `json:"cost_of_sales"`
		OperatingExpenses section `json:"operating_expenses"`
		GrossProfit       int64   `json:"gross_profit_cents"`
		GrossMarginBP     *int64  `json:"gross_margin_bp"`
		NetProfit         int64   `json:"net_profit_cents"`
		NetMarginBP       *int64  `json:"net_margin_bp"`
		Comparison        *struct {
			Revenue section `json:"revenue"`
		} `json:"comparison"`
	}
	c.Must(200, "GET", c.B("/reports/profit-and-loss"+q+"&compare=previous_period"), nil, &pl)
	if pl.Revenue.TotalCents != 1400000 || pl.CostOfSales.TotalCents != 300000 || pl.OperatingExpenses.TotalCents != 200000 ||
		pl.GrossProfit != 1100000 || pl.NetProfit != 900000 || *pl.GrossMarginBP != 7857 || *pl.NetMarginBP != 6429 {
		t.Fatalf("P&L: %+v", pl)
	}
	if pl.Comparison == nil || pl.Comparison.Revenue.TotalCents != 0 {
		t.Fatal("February comparison should exist and be empty")
	}
	// The project filter narrows the P&L to tagged lines.
	c.Must(200, "GET", c.B("/reports/profit-and-loss"+q+"&project_id="+project), nil, &pl)
	if pl.Revenue.TotalCents != 1000000 || pl.NetProfit != 1000000 {
		t.Fatalf("project P&L: %+v", pl)
	}

	var bs struct {
		TotalAssets        int64   `json:"total_assets_cents"`
		TotalLiabilities   int64   `json:"total_liabilities_cents"`
		TotalLE            int64   `json:"total_liabilities_and_equity_cents"`
		Balanced           bool    `json:"balanced"`
		FinancialYearStart string  `json:"financial_year_start"`
		CurrentAssets      section `json:"current_assets"`
		Equity             section `json:"equity"`
	}
	c.Must(200, "GET", c.B("/reports/balance-sheet?as_of=2026-03-31"), nil, &bs)
	if !bs.Balanced || bs.TotalAssets != 6035000 || bs.TotalLiabilities != 135000 || bs.TotalLE != 6035000 || bs.FinancialYearStart != "2026-03-01" {
		t.Fatalf("balance sheet: %+v", bs)
	}
	last := bs.Equity.Lines[len(bs.Equity.Lines)-1]
	if last.AmountCents != 900000 || last.Drill.Kind != "profit_and_loss" || last.Drill.Params["from"] != "2026-03-01" {
		t.Fatalf("current year profit line: %+v", last)
	}
	// Every account line drills to a ledger query whose closing balance equals the figure.
	for _, l := range bs.CurrentAssets.Lines {
		var led struct {
			Closing int64 `json:"closing_balance_cents"`
		}
		c.Must(200, "GET", c.B("/ledger?account_id="+l.Drill.Params["account_id"]+"&to="+l.Drill.Params["to"]), nil, &led)
		if led.Closing != l.AmountCents {
			t.Fatalf("drill for %s gives %d, report says %d", l.Name, led.Closing, l.AmountCents)
		}
	}

	var cf struct {
		Opening    int64   `json:"opening_cash_cents"`
		Closing    int64   `json:"closing_cash_cents"`
		NetChange  int64   `json:"net_change_cents"`
		Reconciles bool    `json:"reconciles"`
		Operating  section `json:"operating"`
	}
	c.Must(200, "GET", c.B("/reports/cash-flow"+q), nil, &cf)
	if cf.Opening != 5000000 || cf.Closing != 5575000 || cf.NetChange != 575000 || !cf.Reconciles || cf.Operating.TotalCents != 575000 {
		t.Fatalf("cash flow: %+v", cf)
	}
	for _, l := range cf.Operating.Lines {
		if l.Name == "Receipts from customers" {
			var led struct {
				Credit int64 `json:"total_credit_cents"`
				Debit  int64 `json:"total_debit_cents"`
			}
			p := l.Drill.Params
			c.Must(200, "GET", c.B("/ledger?account_id="+p["account_id"]+"&from="+p["from"]+"&to="+p["to"]+"&cash=true"), nil, &led)
			if l.AmountCents != 1150000 || led.Credit-led.Debit != l.AmountCents {
				t.Fatalf("receipts drill: line %d, ledger %+v", l.AmountCents, led)
			}
		}
	}

	var vat struct {
		OutputVAT  int64 `json:"output_vat_cents"`
		InputVAT   int64 `json:"input_vat_cents"`
		NetPayable int64 `json:"net_payable_cents"`
		Untagged   int64 `json:"untagged_difference_cents"`
		Rates      []struct {
			Code       string `json:"code"`
			OutputBase int64  `json:"output_base_cents"`
			InputBase  int64  `json:"input_base_cents"`
		} `json:"rates"`
	}
	c.Must(200, "GET", c.B("/reports/vat"+q), nil, &vat)
	if vat.OutputVAT != 210000 || vat.InputVAT != 75000 || vat.NetPayable != 135000 || vat.Untagged != 0 || len(vat.Rates) != 1 ||
		vat.Rates[0].OutputBase != 1400000 || vat.Rates[0].InputBase != 500000 {
		t.Fatalf("VAT: %+v", vat)
	}

	var ar struct {
		Totals struct {
			D1to30 int64 `json:"days_1_30_cents"`
			Total  int64 `json:"total_cents"`
		} `json:"totals"`
		Control    int64 `json:"control_account_cents"`
		Difference int64 `json:"difference_cents"`
		Contacts   []struct {
			ContactID string `json:"contact_id"`
		} `json:"contacts"`
	}
	c.Must(200, "GET", c.B("/reports/aged-receivables?as_of=2026-04-30"), nil, &ar)
	if ar.Totals.Total != 460000 || ar.Totals.D1to30 != 460000 || ar.Control != 460000 || ar.Difference != 0 || len(ar.Contacts) != 1 || ar.Contacts[0].ContactID != custB {
		t.Fatalf("aged receivables: %+v", ar)
	}
	// As of 14 March, before A paid, both invoices were open.
	c.Must(200, "GET", c.B("/reports/aged-receivables?as_of=2026-03-14"), nil, &ar)
	if ar.Totals.Total != 1610000 || ar.Difference != 0 {
		t.Fatalf("historical ageing: %+v", ar)
	}
	var ap struct {
		Totals struct {
			Total int64 `json:"total_cents"`
		} `json:"totals"`
		Difference int64 `json:"difference_cents"`
	}
	c.Must(200, "GET", c.B("/reports/aged-payables?as_of=2026-03-31"), nil, &ap)
	if ap.Totals.Total != 0 || ap.Difference != 0 {
		t.Fatalf("aged payables: %+v", ap)
	}

	type prow struct {
		ID          *string `json:"id"`
		Revenue     int64   `json:"revenue_cents"`
		DirectCosts int64   `json:"direct_costs_cents"`
		Overheads   int64   `json:"overheads_cents"`
	}
	var prof struct {
		Rows        []prow `json:"rows"`
		Unallocated prow   `json:"unallocated"`
		Total       prow   `json:"total"`
	}
	c.Must(200, "GET", c.B("/reports/profitability"+q+"&dimension=customer"), nil, &prof)
	if len(prof.Rows) != 2 || *prof.Rows[0].ID != custA || prof.Rows[0].Revenue != 1000000 || prof.Rows[1].Revenue != 400000 ||
		prof.Total.Revenue != 1400000 || prof.Total.DirectCosts != 300000 || prof.Total.Overheads != 200000 {
		t.Fatalf("customer profitability: %+v", prof)
	}
	c.Must(200, "GET", c.B("/reports/profitability"+q+"&dimension=project"), nil, &prof)
	if len(prof.Rows) != 1 || prof.Rows[0].Revenue != 1000000 || prof.Unallocated.Revenue != 400000 {
		t.Fatalf("project profitability: %+v", prof)
	}

	var be struct {
		Revenue          int64  `json:"revenue_cents"`
		Variable         int64  `json:"variable_costs_cents"`
		Fixed            int64  `json:"fixed_costs_cents"`
		CMBP             *int64 `json:"contribution_margin_bp"`
		BreakEvenRevenue *int64 `json:"break_even_revenue_cents"`
		Reachable        bool   `json:"reachable"`
	}
	c.Must(200, "GET", c.B("/reports/break-even"+q), nil, &be)
	if be.Revenue != 1400000 || be.Variable != 300000 || be.Fixed != 200000 || *be.CMBP != 7857 || !be.Reachable || *be.BreakEvenRevenue != 254550 {
		t.Fatalf("break-even: %+v %d", be, *be.BreakEvenRevenue)
	}

	var dash struct {
		Metrics []struct {
			Key   string `json:"key"`
			Value *int64 `json:"value"`
		} `json:"metrics"`
		Months []struct {
			Month   string `json:"month"`
			Revenue int64  `json:"revenue_cents"`
			Cash    int64  `json:"closing_cash_cents"`
		} `json:"months"`
		Alerts []struct {
			Code string `json:"code"`
		} `json:"alerts"`
	}
	c.Must(200, "GET", c.B("/dashboard?as_of=2026-04-30"), nil, &dash)
	m := map[string]int64{}
	for _, x := range dash.Metrics {
		if x.Value != nil {
			m[x.Key] = *x.Value
		}
	}
	if m["cash"] != 5575000 || m["receivables"] != 460000 || m["vat_position"] != 135000 || len(dash.Months) != 12 {
		t.Fatalf("dashboard metrics: %+v", m)
	}
	mar := dash.Months[10]
	if mar.Month != "2026-03" || mar.Revenue != 1400000 || mar.Cash != 5575000 {
		t.Fatalf("march point: %+v", mar)
	}
	codes := map[string]bool{}
	for _, a := range dash.Alerts {
		codes[a.Code] = true
	}
	if !codes["overdue_invoices"] || codes["low_cash"] {
		t.Fatalf("alerts: %+v", dash.Alerts)
	}

	var snap struct {
		ID      string         `json:"id"`
		Payload map[string]any `json:"payload"`
	}
	c.Must(201, "POST", c.B("/reports/snapshots"), map[string]any{"kind": "balance_sheet", "to": "2026-03-31"}, &snap)
	if snap.Payload["balanced"] != true {
		t.Fatalf("snapshot: %+v", snap)
	}
	var list struct{ Data []any }
	c.Must(200, "GET", c.B("/reports/snapshots"), nil, &list)
	if len(list.Data) != 1 {
		t.Fatal("snapshot not listed")
	}
	_ = custB
}

// The finance customer view lists that customer's receipts from the payments filter.
func TestPaymentsFilterByCustomer(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Receipts Co", true)
	custA, custB, _ := march(t, c)
	var list struct {
		Data []struct {
			CustomerID *string `json:"customer_id"`
			Direction  string  `json:"direction"`
		} `json:"data"`
	}
	c.Must(200, "GET", c.B("/payments?direction=received&customer_id="+custA), nil, &list)
	if len(list.Data) != 1 || list.Data[0].CustomerID == nil || *list.Data[0].CustomerID != custA || list.Data[0].Direction != "received" {
		t.Fatalf("customer A receipts: %+v", list.Data)
	}
	c.Must(200, "GET", c.B("/payments?direction=received&customer_id="+custB), nil, &list)
	if len(list.Data) != 0 {
		t.Fatalf("customer B has no receipts, got %d", len(list.Data))
	}
	c.Must(400, "GET", c.B("/payments?customer_id=not-a-uuid"), nil, nil)
}
