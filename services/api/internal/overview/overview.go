// Package overview builds the Business workspace home: operational tiles and the owner's action
// list, each with the path of the filtered records behind it, and the approvals inbox that
// gathers decisions waiting on the caller from purchasing and leave. Financial alerts come from
// the finance dashboard and keep their finance drill-downs, so the two workspaces agree.
package overview

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
	"github.com/wedeliver01/business-os/services/api/internal/reports"
)

type Handler struct{ db *database.DB }

func NewHandler(db *database.DB) *Handler { return &Handler{db: db} }

func (h *Handler) Routes(r chi.Router) {
	member := authz.Require(authz.DashboardView)
	r.With(member).Get("/overview", h.overview)
	r.With(member).Get("/approvals", h.approvals)
}

// Tile is one figure on the Business home. Href is the list, relative to the business, that
// shows exactly the records counted.
type Tile struct {
	Key     string `json:"key"`
	Section string `json:"section"`
	Label   string `json:"label"`
	Unit    string `json:"unit"` // count or cents
	Value   int64  `json:"value"`
	Tone    string `json:"tone"` // neutral, attention, critical
	Href    string `json:"href"`
}

// ActionItem is something the owner or the caller should act on.
type ActionItem struct {
	Severity  string         `json:"severity"` // critical, warning, info
	Workspace string         `json:"workspace"`
	Code      string         `json:"code"`
	Title     string         `json:"title"`
	Body      string         `json:"body"`
	Href      string         `json:"href,omitempty"`
	Drill     *reports.Drill `json:"drill,omitempty"`
}

type Overview struct {
	AsOf        web.Date         `json:"as_of"`
	Tiles       []Tile           `json:"tiles"`
	Actions     []ActionItem     `json:"actions"`
	Pipeline    []PipelineStage  `json:"pipeline"`
	Finance     []reports.Metric `json:"finance"`
	MyWork      []WorkItem       `json:"my_work"`
	UpcomingOff []AwayEntry      `json:"away_this_week"`
}

type PipelineStage struct {
	ID         uuid.UUID `json:"id" db:"id"`
	Name       string    `json:"name" db:"name"`
	Outcome    string    `json:"outcome" db:"outcome"`
	Count      int64     `json:"count" db:"count"`
	ValueCents int64     `json:"value_cents" db:"value_cents"`
}

type WorkItem struct {
	Kind    string     `json:"kind" db:"kind"`
	ID      uuid.UUID  `json:"id" db:"id"`
	Number  string     `json:"number" db:"number"`
	Title   string     `json:"title" db:"title"`
	DueDate *web.Date  `json:"due_date" db:"due_date"`
	Status  string     `json:"status" db:"status"`
	Context *string    `json:"context" db:"context"`
	Parent  *uuid.UUID `json:"parent_id" db:"parent_id"`
}

type AwayEntry struct {
	EmployeeID uuid.UUID `json:"employee_id" db:"employee_id"`
	Name       string    `json:"name" db:"name"`
	StartDate  web.Date  `json:"start_date" db:"start_date"`
	EndDate    web.Date  `json:"end_date" db:"end_date"`
}

type counts struct {
	MyOpen, MyOverdue, MyToday                     int64
	TeamOverdue, Blocked                           int64
	OpenLeads, LeadsOverdue, LeadsToday, NewLeads7 int64
	PipelineCents                                  int64
	ProjectsActive, ProjectsAttention              int64
	ChecklistsActive, StepsOverdue, MyStepsOpen    int64
	OnLeaveToday, LeavePending, Onboarding         int64
	MaintenanceDue, WarrantySoon                   int64
	BelowReorder                                   int64
	RequestsPending, OrdersPending, OrdersAwaiting int64
}

func (h *Handler) overview(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Overview, error) {
		return Build(ctx, tx, p, web.Today())
	})
}

// Build gathers the overview. A tile or action the caller may not see is left out, not zeroed.
func Build(ctx context.Context, tx pgx.Tx, p *authz.Principal, today time.Time) (Overview, error) {
	o := Overview{AsOf: web.D(today), Tiles: []Tile{}, Actions: []ActionItem{}, Pipeline: []PipelineStage{}, Finance: []reports.Metric{},
		MyWork: []WorkItem{}, UpcomingOff: []AwayEntry{}}
	var c counts
	err := tx.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM tasks WHERE assignee_user_id = $2 AND status IN ('todo','in_progress','blocked')),
		(SELECT count(*) FROM tasks WHERE assignee_user_id = $2 AND status IN ('todo','in_progress','blocked') AND due_date < $1),
		(SELECT count(*) FROM tasks WHERE assignee_user_id = $2 AND status IN ('todo','in_progress','blocked') AND due_date = $1),
		(SELECT count(*) FROM tasks WHERE status IN ('todo','in_progress','blocked') AND due_date < $1),
		(SELECT count(*) FROM tasks WHERE status = 'blocked'),
		(SELECT count(*) FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id WHERE l.archived_at IS NULL AND s.outcome = 'open'),
		(SELECT count(*) FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id WHERE l.archived_at IS NULL AND s.outcome = 'open' AND l.next_action_date < $1),
		(SELECT count(*) FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id WHERE l.archived_at IS NULL AND s.outcome = 'open' AND l.next_action_date = $1),
		(SELECT count(*) FROM leads WHERE created_at >= $1::date - 7),
		(SELECT coalesce(sum(l.estimated_value_cents), 0)::bigint FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id WHERE l.archived_at IS NULL AND s.outcome = 'open'),
		(SELECT count(*) FROM projects WHERE status = 'active'),
		(SELECT count(*) FROM projects pj WHERE pj.status = 'active' AND (pj.end_date < $1
		    OR EXISTS (SELECT 1 FROM milestones m WHERE m.project_id = pj.id AND m.completed_at IS NULL AND m.due_date < $1)
		    OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = pj.id AND t.status IN ('todo','in_progress','blocked') AND t.due_date < $1))),
		(SELECT count(*) FROM workflow_runs WHERE status = 'active'),
		(SELECT count(*) FROM workflow_run_steps s JOIN workflow_runs r ON r.id = s.run_id WHERE r.status = 'active' AND s.status = 'pending' AND s.due_date < $1),
		(SELECT count(*) FROM workflow_run_steps s JOIN workflow_runs r ON r.id = s.run_id WHERE r.status = 'active' AND s.status = 'pending' AND s.assignee_user_id = $2),
		(SELECT count(DISTINCT employee_id) FROM leave_requests WHERE status = 'approved' AND $1::date BETWEEN start_date AND end_date),
		(SELECT count(*) FROM leave_requests WHERE status = 'pending'),
		(SELECT count(*) FROM employees WHERE status = 'onboarding'),
		(SELECT count(*) FROM asset_register WHERE status IN ('active','in_maintenance') AND next_maintenance_date <= $1),
		(SELECT count(*) FROM asset_register WHERE status = 'active' AND warranty_expires BETWEEN $1 AND $1::date + 60),
		(SELECT count(*) FROM products pr WHERE pr.track_stock AND pr.is_active AND pr.reorder_point IS NOT NULL
		    AND coalesce((SELECT sum(quantity) FROM stock_movements m WHERE m.product_id = pr.id), 0) <= pr.reorder_point),
		(SELECT count(*) FROM purchase_requests WHERE status = 'submitted'),
		(SELECT count(*) FROM purchase_orders WHERE status = 'pending_approval'),
		(SELECT count(*) FROM purchase_orders WHERE status IN ('approved','partially_received') AND expected_date < $1)`,
		today, p.UserID).Scan(&c.MyOpen, &c.MyOverdue, &c.MyToday, &c.TeamOverdue, &c.Blocked,
		&c.OpenLeads, &c.LeadsOverdue, &c.LeadsToday, &c.NewLeads7, &c.PipelineCents,
		&c.ProjectsActive, &c.ProjectsAttention, &c.ChecklistsActive, &c.StepsOverdue, &c.MyStepsOpen,
		&c.OnLeaveToday, &c.LeavePending, &c.Onboarding, &c.MaintenanceDue, &c.WarrantySoon, &c.BelowReorder,
		&c.RequestsPending, &c.OrdersPending, &c.OrdersAwaiting)
	if err != nil {
		return o, err
	}
	tone := func(n int64, t string) string {
		if n == 0 {
			return "neutral"
		}
		return t
	}
	add := func(ok bool, t Tile) {
		if ok {
			o.Tiles = append(o.Tiles, t)
		}
	}
	act := func(ok bool, n int64, a ActionItem) {
		if ok && n > 0 {
			a.Workspace = "business"
			o.Actions = append(o.Actions, a)
		}
	}
	can := p.Can
	crm := can(authz.CRMView)
	allWork := can(authz.WorkView)
	approvesLeave := can(authz.LeaveApprove)

	add(true, Tile{"my_open", "work", "My open tasks", "count", c.MyOpen, "neutral", "/work/tasks?view=mine"})
	add(true, Tile{"my_overdue", "work", "My overdue tasks", "count", c.MyOverdue, tone(c.MyOverdue, "critical"), "/work/tasks?view=mine&due=overdue"})
	add(true, Tile{"my_today", "work", "Due today", "count", c.MyToday, tone(c.MyToday, "attention"), "/work/tasks?view=mine&due=today"})
	add(allWork, Tile{"team_overdue", "work", "Overdue across the team", "count", c.TeamOverdue, tone(c.TeamOverdue, "attention"), "/work/tasks?view=all&due=overdue"})
	add(allWork || can(authz.OperationsView), Tile{"projects_attention", "work", "Projects needing attention", "count", c.ProjectsAttention, tone(c.ProjectsAttention, "attention"), "/work/projects?health=attention"})
	add(crm, Tile{"open_leads", "crm", "Open leads", "count", c.OpenLeads, "neutral", "/crm/leads?status=open"})
	add(crm, Tile{"pipeline_value", "crm", "Open pipeline value", "cents", c.PipelineCents, "neutral", "/crm/leads?status=open"})
	add(crm, Tile{"followups_overdue", "crm", "Follow-ups overdue", "count", c.LeadsOverdue, tone(c.LeadsOverdue, "critical"), "/crm/leads?due=overdue"})
	add(crm, Tile{"new_leads", "crm", "New leads, last 7 days", "count", c.NewLeads7, "neutral", "/crm/leads?status=all&created=7d"})
	add(can(authz.TeamView), Tile{"on_leave", "team", "On leave today", "count", c.OnLeaveToday, "neutral", "/team/leave?view=calendar"})
	add(approvesLeave, Tile{"leave_pending", "team", "Leave awaiting a decision", "count", c.LeavePending, tone(c.LeavePending, "attention"), "/approvals?kind=leave"})
	add(can(authz.TeamView), Tile{"onboarding", "team", "People onboarding", "count", c.Onboarding, "neutral", "/team?status=onboarding"})
	add(can(authz.WorkflowsManage) || allWork, Tile{"steps_overdue", "operations", "Checklist steps overdue", "count", c.StepsOverdue, tone(c.StepsOverdue, "attention"), "/checklists?attention=overdue"})
	add(true, Tile{"my_steps", "operations", "My checklist steps", "count", c.MyStepsOpen, "neutral", "/checklists?mine=true"})
	add(can(authz.AssetsView), Tile{"maintenance_due", "operations", "Asset maintenance due", "count", c.MaintenanceDue, tone(c.MaintenanceDue, "attention"), "/assets?attention=maintenance"})
	add(can(authz.InventoryView), Tile{"below_reorder", "operations", "Stock below reorder point", "count", c.BelowReorder, tone(c.BelowReorder, "attention"), "/inventory?filter=reorder"})
	add(can(authz.ProcurementApprove), Tile{"po_pending", "purchasing", "Orders awaiting approval", "count", c.OrdersPending + c.RequestsPending, tone(c.OrdersPending+c.RequestsPending, "attention"), "/approvals?kind=purchasing"})
	add(can(authz.ProcurementView), Tile{"po_late", "purchasing", "Deliveries overdue", "count", c.OrdersAwaiting, tone(c.OrdersAwaiting, "attention"), "/procurement/orders?status=late"})

	act(true, c.MyOverdue, ActionItem{Severity: "critical", Code: "my_overdue_tasks", Title: plural(c.MyOverdue, "task assigned to you is overdue", "tasks assigned to you are overdue"),
		Body: "Finish, reschedule or hand them over.", Href: "/work/tasks?view=mine&due=overdue"})
	act(crm, c.LeadsOverdue, ActionItem{Severity: "warning", Code: "followups_overdue", Title: plural(c.LeadsOverdue, "lead follow-up is overdue", "lead follow-ups are overdue"),
		Body: "Leads go cold when the next step slips.", Href: "/crm/leads?due=overdue"})
	act(approvesLeave, c.LeavePending, ActionItem{Severity: "warning", Code: "leave_pending", Title: plural(c.LeavePending, "leave request needs a decision", "leave requests need a decision"),
		Href: "/approvals?kind=leave"})
	act(can(authz.ProcurementApprove), c.RequestsPending+c.OrdersPending, ActionItem{Severity: "warning", Code: "purchasing_pending",
		Title: plural(c.RequestsPending+c.OrdersPending, "purchase request or order needs approval", "purchase requests and orders need approval"), Href: "/approvals?kind=purchasing"})
	act(allWork || can(authz.OperationsView), c.ProjectsAttention, ActionItem{Severity: "warning", Code: "projects_attention",
		Title: plural(c.ProjectsAttention, "active project is behind", "active projects are behind"), Body: "Past their end date, or with overdue milestones or tasks.", Href: "/work/projects?health=attention"})
	act(allWork, c.Blocked, ActionItem{Severity: "info", Code: "blocked_tasks", Title: plural(c.Blocked, "task is blocked", "tasks are blocked"), Href: "/work/tasks?view=all&status=blocked"})
	act(can(authz.WorkflowsManage) || allWork, c.StepsOverdue, ActionItem{Severity: "warning", Code: "steps_overdue",
		Title: plural(c.StepsOverdue, "checklist step is overdue", "checklist steps are overdue"), Href: "/checklists?attention=overdue"})
	act(can(authz.AssetsView), c.MaintenanceDue, ActionItem{Severity: "warning", Code: "maintenance_due",
		Title: plural(c.MaintenanceDue, "asset is due for maintenance", "assets are due for maintenance"), Href: "/assets?attention=maintenance"})
	act(can(authz.AssetsView), c.WarrantySoon, ActionItem{Severity: "info", Code: "warranty_expiring",
		Title: plural(c.WarrantySoon, "asset warranty expires within 60 days", "asset warranties expire within 60 days"), Href: "/assets?attention=warranty"})
	act(can(authz.InventoryView), c.BelowReorder, ActionItem{Severity: "warning", Code: "below_reorder",
		Title: plural(c.BelowReorder, "stock item is at or below its reorder point", "stock items are at or below their reorder point"), Href: "/inventory?filter=reorder"})
	act(can(authz.ProcurementView), c.OrdersAwaiting, ActionItem{Severity: "info", Code: "deliveries_late",
		Title: plural(c.OrdersAwaiting, "supplier delivery is past its expected date", "supplier deliveries are past their expected date"), Href: "/procurement/orders?status=late"})

	// Financial action items and headline figures come from the finance dashboard, filtered by
	// the same permissions, so both workspaces show one set of numbers.
	if fin, err := reports.DashboardFor(ctx, tx, p, today); err != nil {
		return o, err
	} else {
		for _, a := range fin.Alerts {
			o.Actions = append(o.Actions, ActionItem{Severity: a.Severity, Workspace: "finance", Code: a.Code, Title: a.Title, Body: a.Body, Drill: a.Drill})
		}
		keep := map[string]bool{"cash": true, "revenue_mtd": true, "net_profit_mtd": true, "receivables_overdue": true, "receivables": true, "payables_due_7": true, "runway": true}
		for _, m := range fin.Metrics {
			if keep[m.Key] {
				o.Finance = append(o.Finance, m)
			}
		}
	}
	rank := map[string]int{"critical": 0, "warning": 1, "info": 2}
	sort.SliceStable(o.Actions, func(i, j int) bool { return rank[o.Actions[i].Severity] < rank[o.Actions[j].Severity] })

	if crm {
		if o.Pipeline, err = database.Collect[PipelineStage](tx.Query(ctx, `
			SELECT s.id, s.name, s.outcome, count(l.id) AS count, coalesce(sum(l.estimated_value_cents), 0)::bigint AS value_cents
			FROM pipeline_stages s LEFT JOIN leads l ON l.stage_id = s.id AND l.archived_at IS NULL
			WHERE s.is_active AND s.outcome = 'open' GROUP BY s.id ORDER BY s.position`)); err != nil {
			return o, err
		}
	}
	if o.MyWork, err = database.Collect[WorkItem](tx.Query(ctx, `
		(SELECT 'task' AS kind, t.id, t.number, t.title, t.due_date, t.status, coalesce(pj.name, c.name, l.contact_name) AS context, NULL::uuid AS parent_id
		 FROM tasks t LEFT JOIN projects pj ON pj.id = t.project_id LEFT JOIN customers c ON c.id = t.customer_id LEFT JOIN leads l ON l.id = t.lead_id
		 WHERE t.assignee_user_id = $1 AND t.status IN ('todo','in_progress','blocked'))
		UNION ALL
		(SELECT 'checklist_step', s.id, r.number, s.title, s.due_date, s.status, r.name, r.id
		 FROM workflow_run_steps s JOIN workflow_runs r ON r.id = s.run_id WHERE s.assignee_user_id = $1 AND s.status = 'pending' AND r.status = 'active')
		ORDER BY due_date NULLS LAST LIMIT 12`, p.UserID)); err != nil {
		return o, err
	}
	if can(authz.TeamView) {
		if o.UpcomingOff, err = database.Collect[AwayEntry](tx.Query(ctx, `
			SELECT l.employee_id, e.full_name AS name, l.start_date, l.end_date FROM leave_requests l JOIN employees e ON e.id = l.employee_id
			WHERE l.status = 'approved' AND l.start_date <= $1::date + 7 AND l.end_date >= $1 ORDER BY l.start_date, e.full_name LIMIT 20`, today)); err != nil {
			return o, err
		}
	}
	return o, nil
}

// ---------------------------------------------------------------------------------------------
// Approvals inbox
// ---------------------------------------------------------------------------------------------

// Approval is one decision waiting on the caller. The decision itself is made on the source
// record's own screen and endpoint, so its rules (segregation of duties, thresholds) apply once.
type Approval struct {
	Kind          string    `json:"kind" db:"kind"` // purchase_request, purchase_order, leave_request
	ID            uuid.UUID `json:"id" db:"id"`
	Reference     string    `json:"reference" db:"reference"`
	Summary       string    `json:"summary" db:"summary"`
	RequestedBy   uuid.UUID `json:"requested_by" db:"requested_by"`
	RequesterName string    `json:"requester_name" db:"requester_name"`
	AmountCents   *int64    `json:"amount_cents" db:"amount_cents"`
	SubmittedAt   time.Time `json:"submitted_at" db:"submitted_at"`
	NeededBy      *web.Date `json:"needed_by" db:"needed_by"`
	Href          string    `json:"href" db:"-"`
	OwnRequest    bool      `json:"own_request" db:"-"`
}

type Inbox struct {
	Data   []Approval     `json:"data"`
	Counts map[string]int `json:"counts"`
	Note   string         `json:"note"`
}

func (h *Handler) approvals(w http.ResponseWriter, r *http.Request) {
	kind := web.QString(r, "kind")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Inbox, error) {
		return Approvals(ctx, tx, p, kind)
	})
}

// Approvals lists pending decisions the caller is allowed to make. Expense claims are not part of
// this release: expenses are recorded directly by people with finance permissions.
func Approvals(ctx context.Context, tx pgx.Tx, p *authz.Principal, kind string) (Inbox, error) {
	in := Inbox{Data: []Approval{}, Counts: map[string]int{"purchasing": 0, "leave": 0},
		Note: "Purchase requests, purchase orders and leave. Decisions are made on each record, where its approval rules apply."}
	var rows []Approval
	if p.Can(authz.ProcurementApprove) {
		pr, err := database.Collect[Approval](tx.Query(ctx, `
			SELECT 'purchase_request' AS kind, r.id, r.number AS reference,
			       coalesce((SELECT string_agg(description, ', ' ORDER BY line_no) FROM purchase_request_lines WHERE purchase_request_id = r.id), '') AS summary,
			       r.requested_by, u.full_name AS requester_name,
			       (SELECT sum(round(quantity * estimated_unit_cents))::bigint FROM purchase_request_lines WHERE purchase_request_id = r.id) AS amount_cents,
			       r.created_at AS submitted_at, r.needed_by
			FROM purchase_requests r JOIN users u ON u.id = r.requested_by WHERE r.status = 'submitted'
			UNION ALL
			SELECT 'purchase_order', o.id, o.number, s.name, o.created_by, u.full_name, o.total_cents, o.updated_at, o.expected_date
			FROM purchase_orders o JOIN suppliers s ON s.id = o.supplier_id JOIN users u ON u.id = o.created_by WHERE o.status = 'pending_approval'`))
		if err != nil {
			return in, err
		}
		rows = append(rows, pr...)
	}
	lv, err := database.Collect[Approval](tx.Query(ctx, `
		SELECT 'leave_request' AS kind, l.id, e.full_name AS reference,
		       l.leave_type || ': ' || to_char(l.start_date, 'DD Mon') || ' to ' || to_char(l.end_date, 'DD Mon YYYY') || ' (' || trim(to_char(l.days, 'FM990.0')) || ' days)' AS summary,
		       l.requested_by, u.full_name AS requester_name, NULL::bigint AS amount_cents, l.created_at AS submitted_at, l.start_date AS needed_by
		FROM leave_requests l JOIN employees e ON e.id = l.employee_id JOIN users u ON u.id = l.requested_by
		WHERE l.status = 'pending' AND ($1 OR e.manager_id IN (SELECT id FROM employees WHERE user_id = $2))
		  AND (e.user_id IS DISTINCT FROM $2 OR $3)`, p.Can(authz.LeaveApprove), p.UserID, p.Role == "owner"))
	if err != nil {
		return in, err
	}
	rows = append(rows, lv...)
	for _, a := range rows {
		group := "purchasing"
		switch a.Kind {
		case "purchase_request":
			a.Href = "/procurement/requests/" + a.ID.String()
		case "purchase_order":
			a.Href = "/procurement/orders/" + a.ID.String()
		case "leave_request":
			group = "leave"
			a.Href = "/team/leave?request=" + a.ID.String()
		}
		a.OwnRequest = a.RequestedBy == p.UserID
		in.Counts[group]++
		if kind == "" || kind == group || kind == a.Kind {
			in.Data = append(in.Data, a)
		}
	}
	sort.SliceStable(in.Data, func(i, j int) bool { return in.Data[i].SubmittedAt.Before(in.Data[j].SubmittedAt) })
	return in, nil
}

func plural(n int64, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return fmt.Sprintf("%d %s", n, many)
}
