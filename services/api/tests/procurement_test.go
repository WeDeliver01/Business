package tests

import (
	"testing"

	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

type order struct {
	ID         string `json:"id"`
	Number     string `json:"number"`
	Status     string `json:"status"`
	TotalCents int64  `json:"total_cents"`
	Lines      []struct {
		ID       string `json:"id"`
		Quantity string `json:"quantity"`
		Received string `json:"quantity_received"`
		Billed   string `json:"quantity_billed"`
	} `json:"lines"`
}

func TestProcurementLandedCostComparison(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Bakery Co", true)
	metro, depot := supplier(t, c, "Metro Wholesale"), supplier(t, c, "Baker's Depot")
	var flour idOnly
	c.Must(201, "POST", c.B("/products"), map[string]any{"name": "Flour 10kg", "kind": "product", "expense_account_id": c.Account("5000")}, &flour)
	c.Must(201, "POST", c.B("/supplier-products"), map[string]any{"supplier_id": metro, "product_id": flour.ID, "name": "Flour 10kg",
		"unit_price_cents": 20000, "delivery_fee_cents": 15000, "free_delivery_over_cents": 100000}, nil)
	c.Must(201, "POST", c.B("/supplier-products"), map[string]any{"supplier_id": depot, "product_id": flour.ID, "name": "Cake flour 10kg",
		"unit_price_cents": 21850, "price_includes_vat": true, "delivery_fee_cents": 30000, "min_order_qty": "10"}, nil)

	type offers struct {
		Offers []struct {
			SupplierID string   `json:"supplier_id"`
			OrderQty   string   `json:"order_qty"`
			Landed     int64    `json:"landed_cost_cents"`
			Unit       int64    `json:"landed_unit_cost_cents"`
			Warnings   []string `json:"warnings"`
		} `json:"offers"`
	}
	// Need 4: Metro is 800.00 + 150.00 delivery; Depot forces 10 at 190.00 ex VAT + 300.00.
	var cmp offers
	c.Must(200, "GET", c.B("/procurement/compare?product_id="+flour.ID+"&quantity=4"), nil, &cmp)
	if len(cmp.Offers) != 2 || cmp.Offers[0].SupplierID != metro || cmp.Offers[0].Landed != 95000 ||
		cmp.Offers[1].Landed != 220000 || cmp.Offers[1].OrderQty != "10" || len(cmp.Offers[1].Warnings) == 0 {
		t.Fatalf("need 4: %+v", cmp)
	}
	// Need 10: Metro's delivery is free over 1 000.00, so 2 000.00 against Depot's 2 200.00.
	c.Must(200, "GET", c.B("/procurement/compare?product_id="+flour.ID+"&quantity=10"), nil, &cmp)
	if cmp.Offers[0].SupplierID != metro || cmp.Offers[0].Landed != 200000 || cmp.Offers[0].Unit != 20000 {
		t.Fatalf("need 10: %+v", cmp)
	}
}

func TestProcureToPayWithThreeWayMatch(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Bakery Co", true)
	metro, depot := supplier(t, c, "Metro Wholesale"), supplier(t, c, "Baker's Depot")
	ap := c.Account("2000")

	// A request, approved by its raiser because nobody else can approve in this business.
	var req struct {
		ID     string `json:"id"`
		Status string `json:"status"`
		Lines  []struct {
			ID string `json:"id"`
		} `json:"lines"`
	}
	c.Must(201, "POST", c.B("/purchase-requests"), map[string]any{"justification": "December stock", "lines": []map[string]any{
		{"description": "Flour 10kg", "quantity": "30", "estimated_unit_cents": 20000}}}, &req)
	c.Must(200, "POST", c.B("/purchase-requests/"+req.ID+"/approve"), map[string]any{}, &req)
	if req.Status != "approved" {
		t.Fatalf("request: %+v", req)
	}

	quote := func(sup string, unit, delivery int64) string {
		var q idOnly
		c.Must(201, "POST", c.B("/supplier-quotes"), map[string]any{"purchase_request_id": req.ID, "supplier_id": sup, "quote_date": "2026-12-01",
			"delivery_fee_cents": delivery, "lines": []map[string]any{{"request_line_id": req.Lines[0].ID, "description": "Flour 10kg", "quantity": "30", "unit_price_cents": unit}}}, &q)
		return q.ID
	}
	qMetro, qDepot := quote(metro, 19500, 0), quote(depot, 19000, 30000)
	var qc struct {
		Recommended string `json:"recommended_quote_id"`
	}
	c.Must(200, "GET", c.B("/purchase-requests/"+req.ID+"/quotes"), nil, &qc)
	if qc.Recommended != qMetro {
		t.Fatalf("5 850.00 beats 6 000.00 including delivery: %+v", qc)
	}

	var po order
	c.Must(201, "POST", c.B("/supplier-quotes/"+qMetro+"/accept"), map[string]any{"order_date": "2026-12-01"}, &po)
	if po.Status != "draft" || po.TotalCents != 672750 {
		t.Fatalf("order from quote: %+v", po)
	}
	c.Must(409, "POST", c.B("/supplier-quotes/"+qDepot+"/accept"), map[string]any{}, nil)

	// 6 727.50 is above the 5 000.00 threshold, so it waits for approval.
	c.Must(200, "POST", c.B("/purchase-orders/"+po.ID+"/submit"), nil, &po)
	if po.Status != "pending_approval" {
		t.Fatalf("submit: %+v", po)
	}
	c.Must(409, "POST", c.B("/purchase-orders/"+po.ID+"/receipts"), map[string]any{"received_date": "2026-12-03"}, nil)
	c.Must(200, "POST", c.B("/purchase-orders/"+po.ID+"/approve"), nil, &po)
	if po.Status != "approved" {
		t.Fatalf("approve: %+v", po)
	}

	// 20 delivered, 2 rejected: 18 accepted.
	line := po.Lines[0].ID
	c.Must(201, "POST", c.B("/purchase-orders/"+po.ID+"/receipts"), map[string]any{"received_date": "2026-12-03", "lines": []map[string]any{
		{"purchase_order_line_id": line, "quantity_received": "20", "quantity_rejected": "2", "note": "two bags torn"}}}, &po)
	if po.Status != "partially_received" || po.Lines[0].Received != "18" {
		t.Fatalf("receipt: %+v", po)
	}
	c.Must(422, "POST", c.B("/purchase-orders/"+po.ID+"/receipts"), map[string]any{"received_date": "2026-12-04", "lines": []map[string]any{
		{"purchase_order_line_id": line, "quantity_received": "13"}}}, nil)

	// The bill for what arrived matches and posts.
	type match struct {
		Status string   `json:"match_status"`
		Notes  []string `json:"match_notes"`
		Posted bool     `json:"posted"`
		Bill   struct {
			ID         string `json:"id"`
			Status     string `json:"status"`
			TotalCents int64  `json:"total_cents"`
		} `json:"bill"`
	}
	var m match
	c.Must(201, "POST", c.B("/purchase-orders/"+po.ID+"/bill"), map[string]any{"supplier_reference": "MW-5501", "bill_date": "2026-12-04", "post": true}, &m)
	if m.Status != "matched" || !m.Posted || m.Bill.TotalCents != 403650 || balance(t, c, ap) != -403650 {
		t.Fatalf("matched bill: %+v AP %d", m, balance(t, c, ap))
	}

	// Billing the other 12 before they arrive, at a higher price, is held as a draft.
	c.Must(201, "POST", c.B("/purchase-orders/"+po.ID+"/bill"), map[string]any{"supplier_reference": "MW-5502", "bill_date": "2026-12-05", "post": true,
		"lines": []map[string]any{{"purchase_order_line_id": line, "quantity": "12", "unit_price_cents": 20500}}}, &m)
	if m.Status != "variance" || m.Posted || m.Bill.Status != "draft" || len(m.Notes) != 2 {
		t.Fatalf("variance bill: %+v", m)
	}
	c.Must(422, "POST", c.B("/purchase-orders/"+po.ID+"/bill"), map[string]any{"supplier_reference": "MW-5503", "bill_date": "2026-12-05",
		"lines": []map[string]any{{"purchase_order_line_id": line, "quantity": "1"}}}, nil)

	var sum struct {
		Commitments int64 `json:"open_commitments_cents"`
		Variance    int   `json:"bills_with_match_variance"`
	}
	c.Must(200, "GET", c.B("/procurement/summary"), nil, &sum)
	if sum.Commitments != 0 || sum.Variance != 1 {
		t.Fatalf("summary with variance draft: %+v", sum)
	}
	// Deleting the draft releases its quantity back to the order.
	c.Must(204, "DELETE", c.B("/bills/"+m.Bill.ID), nil, nil)
	c.Must(200, "GET", c.B("/procurement/summary"), nil, &sum)
	if sum.Commitments != 269100 || sum.Variance != 0 {
		t.Fatalf("summary after delete: %+v", sum)
	}

	c.Must(409, "POST", c.B("/purchase-orders/"+po.ID+"/cancel"), map[string]any{"reason": "no longer needed"}, nil)
	c.Must(200, "POST", c.B("/purchase-orders/"+po.ID+"/close"), nil, &po)
	if po.Status != "closed" {
		t.Fatalf("close: %+v", po)
	}

	// Below the threshold an order is approved on submission.
	var small order
	c.Must(201, "POST", c.B("/purchase-orders"), map[string]any{"supplier_id": depot, "order_date": "2026-12-05", "submit": true,
		"lines": []map[string]any{{"description": "Piping bags", "quantity": "2", "unit_price_cents": 5000}}}, &small)
	if small.Status != "approved" || small.Number != "PO-000002" {
		t.Fatalf("small order: %+v", small)
	}
}
