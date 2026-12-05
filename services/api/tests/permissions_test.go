package tests

import (
	"testing"

	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

// TestRolesEnforced checks the default grants: a viewer reads but cannot write, an employee
// can raise purchase requests but not see the ledger, and a procurement manager cannot post
// journals. Changing a role's grants takes effect on the next request.
func TestRolesEnforced(t *testing.T) {
	env := testkit.New(t)
	owner := env.Signup("Owner Co", true)
	viewer := env.Invite(owner, "Vera Viewer", "viewer")
	employee := env.Invite(owner, "Eli Employee", "employee")
	buyer := env.Invite(owner, "Paula Buyer", "procurement_manager")
	cust := customer(t, owner, "Client")
	sales := owner.Account("4000")
	inv := map[string]any{"customer_id": cust, "issue_date": "2026-02-01", "lines": []map[string]any{
		{"description": "x", "quantity": "1", "unit_price_cents": 100, "account_id": sales}}}

	viewer.Must(200, "GET", viewer.B("/invoices"), nil, nil)
	viewer.Must(200, "GET", viewer.B("/reports/profit-and-loss"), nil, nil)
	viewer.Must(403, "POST", viewer.B("/invoices"), inv, nil)
	viewer.Must(403, "POST", viewer.B("/journal-entries"), map[string]any{}, nil)
	viewer.Must(403, "GET", viewer.B("/audit-logs"), nil, nil)

	employee.Must(403, "GET", employee.B("/ledger"), nil, nil)
	employee.Must(403, "GET", employee.B("/invoices"), nil, nil)
	// The dashboard is open to employees but must not leak any figure their role cannot see.
	var dash struct {
		Metrics []any `json:"metrics"`
		Months  []any `json:"months"`
		Alerts  []any `json:"alerts"`
	}
	employee.Must(200, "GET", employee.B("/dashboard?as_of=2026-02-01"), nil, &dash)
	if len(dash.Metrics) != 0 || len(dash.Months) != 0 || len(dash.Alerts) != 0 {
		t.Fatalf("dashboard leaks to an employee: %+v", dash)
	}
	var req idOnly
	employee.Must(201, "POST", employee.B("/purchase-requests"), map[string]any{"lines": []map[string]any{{"description": "Gloves", "quantity": "5"}}}, &req)
	employee.Must(403, "POST", employee.B("/purchase-requests/"+req.ID+"/approve"), map[string]any{}, nil)

	buyer.Must(403, "POST", buyer.B("/journal-entries"), map[string]any{}, nil)
	buyer.Must(403, "GET", buyer.B("/bank-accounts"), nil, nil)
	buyer.Must(200, "POST", buyer.B("/purchase-requests/"+req.ID+"/approve"), map[string]any{}, nil)

	// Grants are per business: let viewers create invoices, then take it away again.
	var perms struct {
		Permissions []string `json:"permissions"`
	}
	owner.Must(200, "GET", owner.B("/roles"), nil, nil)
	owner.Must(200, "PUT", owner.B("/roles/viewer"), map[string]any{"permissions": []string{"dashboard.view", "sales.view", "sales.manage"}}, &perms)
	viewer.Must(201, "POST", viewer.B("/invoices"), inv, nil)
	viewer.Must(403, "GET", viewer.B("/reports/profit-and-loss"), nil, nil)
	owner.Must(200, "PUT", owner.B("/roles/viewer"), map[string]any{"permissions": []string{"dashboard.view", "sales.view"}}, nil)
	viewer.Must(403, "POST", viewer.B("/invoices"), inv, nil)
}

// TestSegregationOfDuties: once a second approver exists, nobody approves their own order.
func TestSegregationOfDuties(t *testing.T) {
	env := testkit.New(t)
	owner := env.Signup("Controls Co", true)
	buyer := env.Invite(owner, "Paula Buyer", "procurement_manager")
	sup := supplier(t, owner, "Big Supplier")
	var po order
	buyer.Must(201, "POST", buyer.B("/purchase-orders"), map[string]any{"supplier_id": sup, "order_date": "2026-12-01", "submit": true,
		"lines": []map[string]any{{"description": "Oven", "quantity": "1", "unit_price_cents": 2000000}}}, &po)
	if po.Status != "pending_approval" {
		t.Fatalf("order: %+v", po)
	}
	var e apiErr
	if s := buyer.Do("POST", buyer.B("/purchase-orders/"+po.ID+"/approve"), nil, &e); s != 403 || e.Error.Code != "segregation_of_duties" {
		t.Fatalf("self approval allowed: %d %+v", s, e)
	}
	owner.Must(200, "POST", owner.B("/purchase-orders/"+po.ID+"/approve"), nil, &po)
	if po.Status != "approved" {
		t.Fatalf("owner approval: %+v", po)
	}
}
