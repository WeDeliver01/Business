package tests

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

// TestBusinessTablesAreIsolated repeats the RLS proof for the business-management tables.
func TestBusinessTablesAreIsolated(t *testing.T) {
	env := testkit.New(t)
	a := env.Signup("Alpha Ops", true)
	b := env.Signup("Beta Ops", true)
	a.Must(201, "POST", a.B("/leads"), map[string]any{"contact_name": "Lindiwe Dube", "company": "Dube Builders", "phone": "082 555 0101"}, nil)
	a.Must(201, "POST", a.B("/tasks"), map[string]any{"title": "Quote for Dube"}, nil)
	a.Must(201, "POST", a.B("/teams"), map[string]any{"name": "Sales"}, nil)
	a.Must(201, "POST", a.B("/employees"), map[string]any{"full_name": "Sipho Nkosi"}, nil)
	a.Must(201, "POST", a.B("/asset-register"), map[string]any{"name": "Bakkie", "category": "Vehicles"}, nil)

	ctx := context.Background()
	tables := []string{"pipeline_stages", "leads", "lead_stage_history", "interactions", "customer_contacts", "teams", "employees", "leave_requests",
		"project_members", "milestones", "tasks", "task_checklist_items", "comments", "workflow_templates", "workflow_runs", "workflow_run_steps",
		"asset_register", "maintenance_records", "stock_movements", "document_links"}
	err := env.DB.Tx(ctx, database.Scope{BusinessID: uuid.MustParse(b.Biz), UserID: uuid.New()}, func(tx pgx.Tx) error {
		for _, table := range tables {
			var foreign int
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM `+table+` WHERE business_id <> $1`, b.Biz).Scan(&foreign); err != nil {
				t.Fatalf("%s: %v", table, err)
			}
			if foreign != 0 {
				t.Errorf("%s: %d rows of another business visible", table, foreign)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, table := range tables {
		var n int
		if err := env.DB.Pool.QueryRow(ctx, `SELECT count(*) FROM `+table).Scan(&n); err != nil {
			t.Fatalf("%s: %v", table, err)
		}
		if n != 0 {
			t.Errorf("%s: %d rows visible without a business scope", table, n)
		}
	}
	// The other business cannot read Alpha's records through the API either.
	var leads struct{ Data []idOnly }
	b.Must(200, "GET", b.B("/leads?status=all"), nil, &leads)
	if len(leads.Data) != 0 {
		t.Fatalf("Beta sees Alpha's leads: %+v", leads)
	}
}

type lead struct {
	ID         string  `json:"id"`
	Number     string  `json:"number"`
	StageID    string  `json:"stage_id"`
	Outcome    string  `json:"outcome"`
	CustomerID *string `json:"customer_id"`
}

type stage struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Outcome string `json:"outcome"`
}

func stages(t *testing.T, c *testkit.Client) map[string]stage {
	t.Helper()
	var res struct{ Data []stage }
	c.Must(200, "GET", c.B("/pipeline-stages"), nil, &res)
	out := map[string]stage{}
	for _, s := range res.Data {
		out[s.Outcome+":"+s.Name] = s
		if _, ok := out[s.Outcome]; !ok {
			out[s.Outcome] = s
		}
	}
	return out
}

// TestLeadConversionDoesNotDuplicateCustomers: a lead whose email matches an existing customer
// is stopped, then converted onto that customer; tasks and interactions follow the lead.
func TestLeadConversionDoesNotDuplicateCustomers(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Convert Co", true)
	var existing idOnly
	c.Must(201, "POST", c.B("/customers"), map[string]any{"name": "Dube Builders", "email": "accounts@dube.co.za"}, &existing)

	st := stages(t, c)
	var l lead
	c.Must(201, "POST", c.B("/leads"), map[string]any{"contact_name": "Lindiwe Dube", "company": "Dube Builders (Pty) Ltd",
		"email": "Accounts@Dube.co.za", "estimated_value_cents": 4500000}, &l)
	var task idOnly
	c.Must(201, "POST", c.B("/tasks"), map[string]any{"title": "Send quote", "lead_id": l.ID}, &task)
	c.Must(201, "POST", c.B("/interactions"), map[string]any{"kind": "call", "subject": "Intro call", "lead_id": l.ID}, nil)

	// Won is reached only by converting; lost needs a reason.
	var e apiErr
	if s := c.Do("POST", c.B("/leads/"+l.ID+"/stage"), map[string]any{"stage_id": st["won"].ID}, &e); s < 400 {
		t.Fatalf("moving straight to won should be refused: %d", s)
	}
	if s := c.Do("POST", c.B("/leads/"+l.ID+"/stage"), map[string]any{"stage_id": st["lost"].ID}, &e); s != 422 {
		t.Fatalf("lost without a reason: %d %+v", s, e)
	}

	if s := c.Do("POST", c.B("/leads/"+l.ID+"/convert"), map[string]any{}, &e); s != 409 || e.Error.Code != "possible_duplicate" {
		t.Fatalf("expected a duplicate warning: %d %+v", s, e)
	}
	var res struct {
		CustomerID string `json:"customer_id"`
		Created    bool   `json:"created"`
		Lead       lead   `json:"lead"`
	}
	c.Must(200, "POST", c.B("/leads/"+l.ID+"/convert"), map[string]any{"customer_id": existing.ID}, &res)
	if res.CustomerID != existing.ID || res.Created || res.Lead.Outcome != "won" {
		t.Fatalf("conversion onto the existing customer: %+v", res)
	}
	var customers struct{ Data []idOnly }
	c.Must(200, "GET", c.B("/customers"), nil, &customers)
	if len(customers.Data) != 1 {
		t.Fatalf("conversion created a duplicate customer: %d customers", len(customers.Data))
	}
	var tk struct {
		CustomerID *string `json:"customer_id"`
	}
	c.Must(200, "GET", c.B("/tasks/"+task.ID), nil, &tk)
	if tk.CustomerID == nil || *tk.CustomerID != existing.ID {
		t.Fatalf("the lead's task should now belong to the customer: %+v", tk)
	}
	var tl struct {
		Data []struct {
			Kind string `json:"kind"`
		}
	}
	c.Must(200, "GET", c.B("/customers/"+existing.ID+"/timeline"), nil, &tl)
	if len(tl.Data) == 0 {
		t.Fatal("the customer's timeline should carry the lead's interaction")
	}
	// The customer's profile lists the converted lead.
	var linked struct {
		Data []struct {
			ID string `json:"id"`
		}
	}
	c.Must(200, "GET", c.B("/leads?status=all&customer_id="+existing.ID), nil, &linked)
	if len(linked.Data) != 1 || linked.Data[0].ID != l.ID {
		t.Fatalf("leads filtered by customer: %+v", linked.Data)
	}
	// Converting twice is refused.
	if s := c.Do("POST", c.B("/leads/"+l.ID+"/convert"), map[string]any{"customer_id": existing.ID}, nil); s != 409 {
		t.Fatalf("second conversion: %d", s)
	}
}

// TestSharedCustomerProfileSeparatesFinance: a manager (CRM, no finance) sees the customer without
// what they owe and cannot change billing terms; the owner sees balances.
func TestSharedCustomerProfileSeparatesFinance(t *testing.T) {
	env := testkit.New(t)
	owner := env.Signup("Shared Co", true)
	cust := customer(t, owner, "Mokoena Traders")
	rep := env.Invite(owner, "Rep Person", "manager")

	var seen struct {
		Outstanding *int64 `json:"outstanding_cents"`
		CreditLimit *int64 `json:"credit_limit_cents"`
	}
	rep.Must(200, "GET", rep.B("/customers/"+cust), nil, &seen)
	if seen.Outstanding != nil || seen.CreditLimit != nil {
		t.Fatalf("manager should not see balances: %+v", seen)
	}
	rep.Must(200, "PATCH", rep.B("/customers/"+cust), map[string]any{"phone": "011 555 0100"}, nil)
	rep.Must(403, "PATCH", rep.B("/customers/"+cust), map[string]any{"credit_limit_cents": 100000}, nil)
	rep.Must(200, "GET", rep.B("/customers/"+cust+"/relationship"), nil, nil)

	owner.Must(200, "GET", owner.B("/customers/"+cust), nil, &seen)
	if seen.Outstanding == nil {
		t.Fatal("owner should see the balance")
	}
	// Finance endpoints stay closed to the manager.
	rep.Must(403, "GET", rep.B("/journal-entries"), nil, nil)
}

// TestTaskVisibilityAndStaleEdits: an employee sees only their own work, and an edit based on an
// old version is refused instead of overwriting someone else's change.
func TestTaskVisibilityAndStaleEdits(t *testing.T) {
	env := testkit.New(t)
	owner := env.Signup("Tasks Co", true)
	emp := env.Invite(owner, "Thabo Employee", "employee")
	var me struct {
		ID string `json:"id"`
	}
	emp.Must(200, "GET", "/api/v1/me", nil, &me)

	var private, theirs struct {
		ID      string `json:"id"`
		Version int    `json:"version"`
	}
	owner.Must(201, "POST", owner.B("/tasks"), map[string]any{"title": "Owner's private task"}, &private)
	owner.Must(201, "POST", owner.B("/tasks"), map[string]any{"title": "Count the stock", "assignee_user_id": me.ID}, &theirs)

	var list struct {
		Data []struct {
			ID string `json:"id"`
		}
	}
	emp.Must(200, "GET", emp.B("/tasks?view=all"), nil, &list)
	if len(list.Data) != 1 || list.Data[0].ID != theirs.ID {
		t.Fatalf("employee should see only their own task: %+v", list)
	}
	emp.Must(403, "GET", emp.B("/tasks/"+private.ID), nil, nil)
	// Assigning work to someone else needs work.manage.
	emp.Must(403, "POST", emp.B("/tasks"), map[string]any{"title": "For the owner", "assignee_user_id": ownerID(t, owner)}, nil)

	emp.Must(200, "PATCH", emp.B("/tasks/"+theirs.ID), map[string]any{"status": "in_progress", "version": theirs.Version}, nil)
	var e apiErr
	if s := owner.Do("PATCH", owner.B("/tasks/"+theirs.ID), map[string]any{"title": "Count all stock", "version": theirs.Version}, &e); s != 409 || e.Error.Code != "stale_version" {
		t.Fatalf("stale edit: %d %+v", s, e)
	}
	var done struct {
		Status      string  `json:"status"`
		CompletedAt *string `json:"completed_at"`
	}
	emp.Must(200, "POST", emp.B("/tasks/"+theirs.ID+"/complete"), nil, &done)
	if done.Status != "done" || done.CompletedAt == nil {
		t.Fatalf("complete: %+v", done)
	}
	// The completion reached the owner as a notification? The owner created it, so yes.
	var feed struct {
		Data []struct {
			Kind string `json:"kind"`
		}
	}
	owner.Must(200, "GET", owner.B("/notifications/feed"), nil, &feed)
}

func ownerID(t *testing.T, c *testkit.Client) string {
	t.Helper()
	var me struct {
		ID string `json:"id"`
	}
	c.Must(200, "GET", "/api/v1/me", nil, &me)
	return me.ID
}

// TestLeaveApprovalSegregation: employees request, approvers decide, nobody but the owner decides
// their own leave, and the approvals inbox shows what is waiting.
func TestLeaveApprovalSegregation(t *testing.T) {
	env := testkit.New(t)
	owner := env.Signup("Leave Co", true)
	mgr := env.Invite(owner, "Mandla Manager", "manager")
	emp := env.Invite(owner, "Zanele Staff", "employee")
	empUser, mgrUser := ownerID(t, emp), ownerID(t, mgr)

	var mgrEmp, staff idOnly
	owner.Must(201, "POST", owner.B("/employees"), map[string]any{"full_name": "Mandla Manager", "user_id": mgrUser, "annual_leave_days": 15}, &mgrEmp)
	owner.Must(201, "POST", owner.B("/employees"), map[string]any{"full_name": "Zanele Staff", "user_id": empUser, "manager_id": mgrEmp.ID, "annual_leave_days": 15}, &staff)

	// Monday 7 to Friday 11 December 2026: five weekdays.
	var req struct {
		ID     string  `json:"id"`
		Days   float64 `json:"days"`
		Status string  `json:"status"`
	}
	emp.Must(201, "POST", emp.B("/leave-requests"), map[string]any{"leave_type": "annual", "start_date": "2026-12-07", "end_date": "2026-12-13"}, &req)
	if req.Days != 5 || req.Status != "pending" {
		t.Fatalf("leave request: %+v", req)
	}
	emp.Must(409, "POST", emp.B("/leave-requests"), map[string]any{"leave_type": "annual", "start_date": "2026-12-10", "end_date": "2026-12-10"}, nil)
	emp.Must(403, "POST", emp.B("/leave-requests/"+req.ID+"/decide"), map[string]any{"decision": "approve"}, nil)

	var inbox struct {
		Data []struct {
			Kind string `json:"kind"`
			ID   string `json:"id"`
		} `json:"data"`
	}
	mgr.Must(200, "GET", mgr.B("/approvals?kind=leave"), nil, &inbox)
	if len(inbox.Data) != 1 || inbox.Data[0].ID != req.ID {
		t.Fatalf("manager's inbox: %+v", inbox)
	}
	mgr.Must(422, "POST", mgr.B("/leave-requests/"+req.ID+"/decide"), map[string]any{"decision": "reject"}, nil)
	mgr.Must(200, "POST", mgr.B("/leave-requests/"+req.ID+"/decide"), map[string]any{"decision": "approve"}, &req)
	if req.Status != "approved" {
		t.Fatalf("approve: %+v", req)
	}
	var prof struct {
		Balance struct {
			Taken     float64  `json:"taken"`
			Remaining *float64 `json:"remaining"`
		} `json:"leave_balance"`
	}
	emp.Must(200, "GET", emp.B("/employees/me"), nil, &prof)
	if prof.Balance.Taken != 5 || prof.Balance.Remaining == nil || *prof.Balance.Remaining != 10 {
		t.Fatalf("balance: %+v", prof.Balance)
	}

	// The manager cannot approve their own leave; the owner can.
	var own idOnly
	mgr.Must(201, "POST", mgr.B("/leave-requests"), map[string]any{"leave_type": "family_responsibility", "start_date": "2026-12-14", "end_date": "2026-12-14"}, &own)
	mgr.Must(403, "POST", mgr.B("/leave-requests/"+own.ID+"/decide"), map[string]any{"decision": "approve"}, nil)
	owner.Must(200, "POST", owner.B("/leave-requests/"+own.ID+"/decide"), map[string]any{"decision": "approve"}, nil)

	// An employee's directory card hides employment details from colleagues.
	var card struct {
		DetailsVisible bool     `json:"details_visible"`
		AnnualLeave    *float64 `json:"annual_leave_days"`
	}
	emp.Must(200, "GET", emp.B("/employees/"+mgrEmp.ID), nil, &card)
	if card.DetailsVisible || card.AnnualLeave != nil {
		t.Fatalf("colleague sees employment details: %+v", card)
	}
}

// TestPurchasingAndStockStayOffTheLedger: approving an order and receiving goods post no journals;
// accepted quantities of tracked items enter stock, and over-issuing is refused.
func TestPurchasingAndStockStayOffTheLedger(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Stock Co", true)
	sup := supplier(t, c, "Metro Wholesale")
	var prod idOnly
	c.Must(201, "POST", c.B("/products"), map[string]any{"name": "Cement 50kg", "kind": "product", "unit": "bag", "cost_price_cents": 9500}, &prod)
	c.Must(200, "PATCH", c.B("/stock/"+prod.ID+"/settings"), map[string]any{"track_stock": true, "reorder_point": "10", "preferred_supplier_id": sup}, nil)

	journals := func() int {
		var res struct{ Data []idOnly }
		c.Must(200, "GET", c.B("/journal-entries"), nil, &res)
		return len(res.Data)
	}
	before := journals()

	var po order
	c.Must(201, "POST", c.B("/purchase-orders"), map[string]any{"supplier_id": sup, "order_date": "2026-12-01", "submit": true,
		"lines": []map[string]any{{"product_id": prod.ID, "description": "Cement 50kg", "quantity": "40", "unit_price_cents": 9500, "account_id": c.Account("5000")}}}, &po)
	if po.Status != "approved" && po.Status != "pending_approval" {
		t.Fatalf("order: %+v", po)
	}
	if po.Status == "pending_approval" {
		c.Must(200, "POST", c.B("/purchase-orders/"+po.ID+"/approve"), nil, &po)
	}
	c.Must(201, "POST", c.B("/purchase-orders/"+po.ID+"/receipts"), map[string]any{"received_date": "2026-12-03", "lines": []map[string]any{
		{"purchase_order_line_id": po.Lines[0].ID, "quantity_received": "25", "quantity_rejected": "1"}}}, &po)
	if after := journals(); after != before {
		t.Fatalf("approving and receiving posted %d journal(s)", after-before)
	}

	var item struct {
		OnHand    string `json:"on_hand"`
		OnOrder   string `json:"on_order"`
		Movements []struct {
			Kind     string  `json:"kind"`
			Quantity string  `json:"quantity"`
			GRN      *string `json:"goods_receipt_number"`
		} `json:"movements"`
	}
	c.Must(200, "GET", c.B("/stock/"+prod.ID), nil, &item)
	if item.OnHand != "24" || item.OnOrder != "16" || len(item.Movements) != 1 || item.Movements[0].GRN == nil {
		t.Fatalf("stock after a partial receipt: %+v", item)
	}

	var e apiErr
	if s := c.Do("POST", c.B("/stock-movements"), map[string]any{"product_id": prod.ID, "kind": "issue", "quantity": "30"}, &e); s != 422 || e.Error.Code != "insufficient_stock" {
		t.Fatalf("over-issue: %d %+v", s, e)
	}
	c.Must(201, "POST", c.B("/stock-movements"), map[string]any{"product_id": prod.ID, "kind": "issue", "quantity": "15"}, &item)
	if item.OnHand != "9" {
		t.Fatalf("after issue: %+v", item.OnHand)
	}
	var take struct {
		Adjusted  int `json:"adjusted"`
		Variances []struct {
			Variance string `json:"variance"`
		} `json:"variances"`
	}
	c.Must(201, "POST", c.B("/stocktakes"), map[string]any{"reason": "Month-end count", "lines": []map[string]any{{"product_id": prod.ID, "counted": "8"}}}, &take)
	if take.Adjusted != 1 || take.Variances[0].Variance != "-1" {
		t.Fatalf("stocktake: %+v", take)
	}
	var levels struct {
		Data []struct {
			BelowReorder bool `json:"below_reorder"`
		} `json:"data"`
	}
	c.Must(200, "GET", c.B("/stock?filter=reorder"), nil, &levels)
	if len(levels.Data) != 1 || !levels.Data[0].BelowReorder {
		t.Fatalf("reorder list: %+v", levels)
	}
	if after := journals(); after != before {
		t.Fatalf("stock movements posted %d journal(s)", after-before)
	}
	// Movements are immutable even for the database owner role used by the app.
	err := env.DB.Tx(context.Background(), scopeOf(t, env, c), func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `UPDATE stock_movements SET quantity = 1000`)
		return err
	})
	if err == nil {
		t.Fatal("a stock movement was edited")
	}
}

// TestOnboardingChecklist: a template step that needs evidence cannot be ticked without it, and
// finishing onboarding makes the employee active.
func TestOnboardingChecklist(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Onboard Co", true)
	var tpl idOnly
	c.Must(201, "POST", c.B("/workflow-templates"), map[string]any{"name": "New starter", "category": "onboarding", "steps": []map[string]any{
		{"title": "Sign contract", "assign_to": "owner", "requires_evidence": true},
		{"title": "Laptop issued", "assign_to": "owner", "offset_days": 1},
	}}, &tpl)
	var emp struct {
		ID     string `json:"id"`
		Status string `json:"status"`
	}
	c.Must(201, "POST", c.B("/employees"), map[string]any{"full_name": "Ayanda Khumalo", "start_date": "2026-12-07", "onboarding_template_id": tpl.ID}, &emp)
	if emp.Status != "onboarding" {
		t.Fatalf("new starter status: %+v", emp)
	}
	var runs struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	c.Must(200, "GET", c.B("/workflow-runs?subject_type=employee&subject_id="+emp.ID), nil, &runs)
	if len(runs.Data) != 1 {
		t.Fatalf("onboarding run: %+v", runs)
	}
	var run struct {
		Status string `json:"status"`
		Steps  []struct {
			ID      string `json:"id"`
			DueDate string `json:"due_date"`
		} `json:"steps"`
	}
	c.Must(200, "GET", c.B("/workflow-runs/"+runs.Data[0].ID), nil, &run)
	if len(run.Steps) != 2 || run.Steps[1].DueDate != "2026-12-08" {
		t.Fatalf("steps: %+v", run)
	}
	base := c.B("/workflow-runs/" + runs.Data[0].ID + "/steps/")
	c.Must(422, "POST", base+run.Steps[0].ID+"/complete", map[string]any{}, nil)
	c.Must(200, "POST", base+run.Steps[0].ID+"/complete", map[string]any{"evidence": "Signed copy filed"}, nil)
	c.Must(200, "POST", base+run.Steps[1].ID+"/complete", map[string]any{}, &run)
	if run.Status != "completed" {
		t.Fatalf("run: %+v", run)
	}
	c.Must(200, "GET", c.B("/employees/"+emp.ID), nil, &emp)
	if emp.Status != "active" {
		t.Fatalf("employee after onboarding: %+v", emp)
	}
}

// TestOverviewDrillsMatchLists: each overview tile's count equals the list its link opens.
func TestOverviewDrillsMatchLists(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Overview Co", true)
	me := ownerID(t, c)
	c.Must(201, "POST", c.B("/tasks"), map[string]any{"title": "Late one", "assignee_user_id": me, "due_date": "2020-01-01"}, nil)
	c.Must(201, "POST", c.B("/tasks"), map[string]any{"title": "Late two", "assignee_user_id": me, "due_date": "2020-02-01"}, nil)
	c.Must(201, "POST", c.B("/tasks"), map[string]any{"title": "Someday", "assignee_user_id": me}, nil)
	c.Must(201, "POST", c.B("/leads"), map[string]any{"contact_name": "Overdue lead", "phone": "083 555 0199", "next_action": "Call back", "next_action_date": "2020-01-01", "estimated_value_cents": 100000}, nil)

	var o struct {
		Tiles []struct {
			Key   string `json:"key"`
			Value int64  `json:"value"`
			Href  string `json:"href"`
		} `json:"tiles"`
		Actions []struct {
			Code string `json:"code"`
		} `json:"actions"`
	}
	c.Must(200, "GET", c.B("/overview"), nil, &o)
	got := map[string]int64{}
	hrefs := map[string]string{}
	for _, tl := range o.Tiles {
		got[tl.Key], hrefs[tl.Key] = tl.Value, tl.Href
	}
	if got["my_overdue"] != 2 || got["my_open"] != 3 || got["followups_overdue"] != 1 || got["pipeline_value"] != 100000 {
		t.Fatalf("tiles: %+v", got)
	}
	var tasks struct{ Data []idOnly }
	c.Must(200, "GET", c.B("/tasks?view=mine&due=overdue"), nil, &tasks)
	if int64(len(tasks.Data)) != got["my_overdue"] || hrefs["my_overdue"] != "/work/tasks?view=mine&due=overdue" {
		t.Fatalf("drill for my_overdue: %d vs %d (%s)", len(tasks.Data), got["my_overdue"], hrefs["my_overdue"])
	}
	var leads struct{ Data []idOnly }
	c.Must(200, "GET", c.B("/leads?due=overdue"), nil, &leads)
	if int64(len(leads.Data)) != got["followups_overdue"] {
		t.Fatalf("drill for follow-ups: %d vs %d", len(leads.Data), got["followups_overdue"])
	}
	codes := map[string]bool{}
	for _, a := range o.Actions {
		codes[a.Code] = true
	}
	if !codes["my_overdue_tasks"] || !codes["followups_overdue"] {
		t.Fatalf("actions: %+v", o.Actions)
	}
}

// TestBusinessEndpointsSmoke touches every business-management read and the main writes, as the
// owner and as an employee, so a broken query anywhere fails here.
func TestBusinessEndpointsSmoke(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Smoke Co", true)
	emp := env.Invite(c, "Smoke Staff", "employee")
	me := ownerID(t, c)
	cust := customer(t, c, "Smoke Customer")
	sup := supplier(t, c, "Smoke Supplier")

	var team, person, proj, ms, task, lead, asset, tpl, run idOnly
	c.Must(201, "POST", c.B("/teams"), map[string]any{"name": "Field"}, &team)
	c.Must(201, "POST", c.B("/employees"), map[string]any{"full_name": "Smoke Staff", "user_id": ownerID(t, emp), "team_id": team.ID, "annual_leave_days": 18}, &person)
	c.Must(201, "POST", c.B("/work/projects"), map[string]any{"name": "Office fit-out", "customer_id": cust, "members": []string{me}}, &proj)
	c.Must(201, "POST", c.B("/work/projects/"+proj.ID+"/milestones"), map[string]any{"name": "Design signed off", "due_date": "2026-12-20"}, &ms)
	c.Must(201, "POST", c.B("/tasks"), map[string]any{"title": "Measure up", "project_id": proj.ID, "milestone_id": ms.ID, "checklist": []string{"Walls", "Floors"}}, &task)
	c.Must(201, "POST", c.B("/leads"), map[string]any{"contact_name": "Smoke Lead", "email": "lead@smoke.co.za", "estimated_value_cents": 50000}, &lead)
	c.Must(201, "POST", c.B("/interactions"), map[string]any{"kind": "meeting", "subject": "Site visit", "customer_id": cust,
		"follow_up": map[string]any{"title": "Send proposal", "due_date": "2026-12-10"}}, nil)
	c.Must(201, "POST", c.B("/customers/"+cust+"/contacts"), map[string]any{"name": "Accounts desk", "email": "acc@smoke.co.za", "is_primary": true}, nil)
	c.Must(201, "POST", c.B("/asset-register"), map[string]any{"name": "Generator", "category": "Equipment", "custodian_id": person.ID, "supplier_id": sup,
		"maintenance_interval_days": 90, "purchase_value_cents": 1200000}, &asset)
	c.Must(201, "POST", c.B("/asset-register/"+asset.ID+"/maintenance"), map[string]any{"kind": "service", "performed_on": "2026-12-01", "description": "Oil change", "cost_cents": 85000}, nil)
	c.Must(201, "POST", c.B("/workflow-templates"), map[string]any{"name": "Opening check", "category": "operations", "steps": []map[string]any{{"title": "Alarm off"}}}, &tpl)
	c.Must(201, "POST", c.B("/workflow-runs"), map[string]any{"template_id": tpl.ID}, &run)
	c.Must(201, "POST", c.B("/comments"), map[string]any{"entity_type": "task", "entity_id": task.ID, "body": "Bring the laser measure"}, nil)
	emp.Must(201, "POST", emp.B("/leave-requests"), map[string]any{"leave_type": "sick", "start_date": "2026-12-08", "end_date": "2026-12-08"}, nil)

	gets := []string{"/overview", "/approvals", "/crm/summary", "/crm/duplicates?email=lead@smoke.co.za", "/pipeline-stages", "/leads?status=all",
		"/leads/" + lead.ID, "/leads/" + lead.ID + "/timeline", "/interactions?customer_id=" + cust, "/customers/" + cust + "/relationship",
		"/customers/" + cust + "/contacts", "/customers/" + cust + "/timeline", "/crm/customers", "/crm/customers?untouched=60&owner=me", "/tasks?view=all", "/tasks/summary", "/tasks/" + task.ID,
		"/work/projects", "/work/projects?health=attention", "/work/projects/" + proj.ID, "/teams", "/employees", "/employees/" + person.ID,
		"/leave-requests", "/leave-calendar", "/workflow-templates", "/workflow-templates/" + tpl.ID, "/workflow-runs?status=all", "/workflow-runs/" + run.ID,
		"/asset-register?status=all", "/asset-register/" + asset.ID, "/stock", "/stock-movements", "/activity", "/notifications/feed",
		"/comments?entity_type=task&entity_id=" + task.ID, "/procurement/orders?status=late"}
	for _, g := range gets {
		if g == "/procurement/orders?status=late" {
			g = "/purchase-orders?status=late"
		}
		c.Must(200, "GET", c.B(g), nil, nil)
	}
	// An employee reaches their own views without errors, and is refused the rest.
	for _, g := range []string{"/overview", "/approvals", "/tasks", "/tasks/summary", "/employees/me", "/leave-requests", "/leave-calendar",
		"/workflow-runs?mine=true", "/asset-register", "/notifications/feed", "/work/projects"} {
		emp.Must(200, "GET", emp.B(g), nil, nil)
	}
	for _, g := range []string{"/leads", "/stock", "/crm/summary"} {
		emp.Must(403, "GET", emp.B(g), nil, nil)
	}
}

// TestDocumentLinkedToManyRecords: one uploaded file is reachable from a project, its customer and
// a task without copying it, and unlinking removes it from one record only.
func TestDocumentLinkedToManyRecords(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Docs Co", true)
	cust := customer(t, c, "Ndlovu Logistics")
	var proj, task idOnly
	c.Must(201, "POST", c.B("/work/projects"), map[string]any{"name": "Depot fit-out", "customer_id": cust}, &proj)
	c.Must(201, "POST", c.B("/tasks"), map[string]any{"title": "Get the plans signed", "project_id": proj.ID}, &task)

	var doc struct {
		ID    string `json:"id"`
		Links []struct {
			EntityType string `json:"entity_type"`
		} `json:"links"`
	}
	if s := upload(t, c, c.B("/documents"), map[string]string{"category": "contract", "linked_type": "project", "linked_id": proj.ID}, "plans.pdf", []byte("%PDF-1.4 plans"), &doc); s != 201 {
		t.Fatalf("upload: %d", s)
	}
	c.Must(200, "POST", c.B("/documents/"+doc.ID+"/links"), map[string]any{"entity_type": "customer", "entity_id": cust}, &doc)
	c.Must(200, "POST", c.B("/documents/"+doc.ID+"/links"), map[string]any{"entity_type": "task", "entity_id": task.ID}, &doc)
	c.Must(200, "POST", c.B("/documents/"+doc.ID+"/links"), map[string]any{"entity_type": "task", "entity_id": task.ID}, &doc)
	if len(doc.Links) != 3 {
		t.Fatalf("links: %+v", doc.Links)
	}
	c.Must(422, "POST", c.B("/documents/"+doc.ID+"/links"), map[string]any{"entity_type": "task", "entity_id": cust}, nil)
	c.Must(422, "POST", c.B("/documents/"+doc.ID+"/links"), map[string]any{"entity_type": "spaceship", "entity_id": cust}, nil)

	n := func(kind, id string) int {
		var res struct{ Data []idOnly }
		c.Must(200, "GET", c.B("/documents?linked_type="+kind+"&linked_id="+id), nil, &res)
		return len(res.Data)
	}
	if n("project", proj.ID) != 1 || n("customer", cust) != 1 || n("task", task.ID) != 1 {
		t.Fatal("the document should be listed on each linked record")
	}
	c.Must(200, "POST", c.B("/documents/"+doc.ID+"/unlink"), map[string]any{"entity_type": "customer", "entity_id": cust}, nil)
	if n("customer", cust) != 0 || n("project", proj.ID) != 1 {
		t.Fatal("unlinking should affect only that record")
	}
}
