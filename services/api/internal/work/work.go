// Package work owns tasks, project delivery (members, milestones, progress, health) and
// checklists. Projects are shared with finance: package costing owns codes, budgets and
// profitability; this package adds the delivery view and reads finance figures only for callers
// allowed to see them. Completing work never posts to the ledger.
package work

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/activity"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/notify"
	"github.com/wedeliver01/business-os/services/api/internal/platform/numbering"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct{ db *database.DB }

func NewHandler(db *database.DB) *Handler { return &Handler{db: db} }

func (h *Handler) Routes(r chi.Router) {
	member := authz.Require(authz.DashboardView)
	manage := authz.Require(authz.WorkManage)
	r.With(member).Get("/tasks", h.listTasks)
	r.With(member).Get("/tasks/summary", h.taskSummary)
	r.With(member).Post("/tasks", h.createTask)
	r.With(member).Get("/tasks/{id}", h.getTask)
	r.With(member).Patch("/tasks/{id}", h.updateTask)
	r.With(member).Post("/tasks/{id}/complete", h.completeTask)
	r.With(member).Post("/tasks/{id}/checklist", h.addChecklistItem)
	r.With(member).Patch("/task-checklist/{id}", h.updateChecklistItem)
	r.With(member).Delete("/task-checklist/{id}", h.deleteChecklistItem)
	r.With(member).Get("/work/projects", h.listProjects)
	r.With(manage).Post("/work/projects", h.createProject)
	r.With(member).Get("/work/projects/{id}", h.getProject)
	r.With(member).Patch("/work/projects/{id}", h.updateProject)
	r.With(manage).Post("/work/projects/{id}/members", h.addMember)
	r.With(manage).Delete("/work/projects/{id}/members/{userID}", h.removeMember)
	r.With(member).Post("/work/projects/{id}/milestones", h.createMilestone)
	r.With(member).Patch("/milestones/{id}", h.updateMilestone)
	r.With(manage).Delete("/milestones/{id}", h.deleteMilestone)
}

// ---------------------------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------------------------

type Task struct {
	ID             uuid.UUID  `json:"id" db:"id"`
	Number         string     `json:"number" db:"number"`
	Title          string     `json:"title" db:"title"`
	Description    *string    `json:"description" db:"description"`
	Status         string     `json:"status" db:"status"`
	Priority       string     `json:"priority" db:"priority"`
	AssigneeUserID *uuid.UUID `json:"assignee_user_id" db:"assignee_user_id"`
	AssigneeName   *string    `json:"assignee_name" db:"assignee_name"`
	StartDate      *web.Date  `json:"start_date" db:"start_date"`
	DueDate        *web.Date  `json:"due_date" db:"due_date"`
	CompletedAt    *time.Time `json:"completed_at" db:"completed_at"`
	CompletedBy    *string    `json:"completed_by_name" db:"completed_by_name"`
	ProjectID      *uuid.UUID `json:"project_id" db:"project_id"`
	ProjectName    *string    `json:"project_name" db:"project_name"`
	MilestoneID    *uuid.UUID `json:"milestone_id" db:"milestone_id"`
	MilestoneName  *string    `json:"milestone_name" db:"milestone_name"`
	CustomerID     *uuid.UUID `json:"customer_id" db:"customer_id"`
	CustomerName   *string    `json:"customer_name" db:"customer_name"`
	LeadID         *uuid.UUID `json:"lead_id" db:"lead_id"`
	LeadName       *string    `json:"lead_name" db:"lead_name"`
	Labels         []string   `json:"labels" db:"labels"`
	ChecklistTotal int        `json:"checklist_total" db:"checklist_total"`
	ChecklistDone  int        `json:"checklist_done" db:"checklist_done"`
	Comments       int        `json:"comment_count" db:"comment_count"`
	Overdue        bool       `json:"overdue" db:"overdue"`
	Version        int        `json:"version" db:"version"`
	CreatedBy      uuid.UUID  `json:"created_by" db:"created_by"`
	CreatedByName  string     `json:"created_by_name" db:"created_by_name"`
	CreatedAt      time.Time  `json:"created_at" db:"created_at"`
	UpdatedAt      time.Time  `json:"updated_at" db:"updated_at"`
}

// The business date is always $1 in queries built on taskSelect.
const taskSelect = `
	SELECT t.id, t.number, t.title, t.description, t.status, t.priority, t.assignee_user_id, au.full_name AS assignee_name,
	       t.start_date, t.due_date, t.completed_at, cu.full_name AS completed_by_name, t.project_id, pr.name AS project_name,
	       t.milestone_id, ms.name AS milestone_name, t.customer_id, c.name AS customer_name, t.lead_id,
	       l.contact_name || coalesce(' (' || l.company || ')', '') AS lead_name, t.labels,
	       (SELECT count(*) FROM task_checklist_items ci WHERE ci.task_id = t.id) AS checklist_total,
	       (SELECT count(*) FROM task_checklist_items ci WHERE ci.task_id = t.id AND ci.done_at IS NOT NULL) AS checklist_done,
	       (SELECT count(*) FROM comments cm WHERE cm.entity_type = 'task' AND cm.entity_id = t.id) AS comment_count,
	       coalesce(t.status IN ('todo','in_progress','blocked') AND t.due_date < $1, false) AS overdue,
	       t.version, t.created_by, cb.full_name AS created_by_name, t.created_at, t.updated_at
	FROM tasks t
	LEFT JOIN users au ON au.id = t.assignee_user_id LEFT JOIN users cu ON cu.id = t.completed_by JOIN users cb ON cb.id = t.created_by
	LEFT JOIN projects pr ON pr.id = t.project_id LEFT JOIN milestones ms ON ms.id = t.milestone_id
	LEFT JOIN customers c ON c.id = t.customer_id LEFT JOIN leads l ON l.id = t.lead_id`

var openStatuses = []string{"todo", "in_progress", "blocked"}

func loadTask(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID) (Task, error) {
	if err := activity.CanSee(ctx, tx, p, "task", id); err != nil {
		return Task{}, err
	}
	t, err := database.One[Task](tx.Query(ctx, taskSelect+` WHERE t.id = $2`, web.Today(), id))
	if t.Labels == nil {
		t.Labels = []string{}
	}
	return t, err
}

// listTasks: view is mine (assigned to me, the default), created (by me), or all. Without
// work.view only work assigned to or created by the caller is returned, whatever the filters.
func (h *Handler) listTasks(w http.ResponseWriter, r *http.Request) {
	project, err := web.QUUID(r, "project_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	customer, err := web.QUUID(r, "customer_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	lead, err := web.QUUID(r, "lead_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	assignee, err := web.QUUID(r, "assignee")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	view, status, due := web.QString(r, "view"), web.QString(r, "status"), web.QString(r, "due")
	priority, label, q := web.QString(r, "priority"), web.QString(r, "label"), web.QString(r, "q")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Task], error) {
		if view == "" {
			view = "mine"
			if project != nil || customer != nil || lead != nil || assignee != nil {
				view = "all"
			}
		}
		if status == "" {
			status = "open"
		}
		rows, err := database.Collect[Task](tx.Query(ctx, taskSelect+`
			WHERE ($2 OR t.assignee_user_id = $3 OR t.created_by = $3)
			  AND CASE $4 WHEN 'mine' THEN t.assignee_user_id = $3 WHEN 'created' THEN t.created_by = $3
			              WHEN 'unassigned' THEN t.assignee_user_id IS NULL ELSE true END
			  AND CASE $5 WHEN 'open' THEN t.status IN ('todo','in_progress','blocked') WHEN 'all' THEN true
			              WHEN 'closed' THEN t.status IN ('done','cancelled') ELSE t.status = $5 END
			  AND CASE $6 WHEN 'overdue' THEN t.due_date < $1 WHEN 'today' THEN t.due_date = $1
			              WHEN 'week' THEN t.due_date BETWEEN $1 AND $1::date + 7 WHEN 'none' THEN t.due_date IS NULL
			              WHEN 'completed_30d' THEN t.completed_at > now() - interval '30 days' ELSE true END
			  AND ($7::uuid IS NULL OR t.project_id = $7) AND ($8::uuid IS NULL OR t.customer_id = $8)
			  AND ($9::uuid IS NULL OR t.lead_id = $9) AND ($10::uuid IS NULL OR t.assignee_user_id = $10)
			  AND ($11 = '' OR t.priority = $11) AND ($12 = '' OR $12 = ANY(t.labels))
			  AND ($13 = '' OR t.title ILIKE '%' || $13 || '%' OR t.number ILIKE '%' || $13 || '%')
			ORDER BY CASE WHEN t.status IN ('done','cancelled') THEN 1 ELSE 0 END, t.due_date NULLS LAST,
			         array_position(ARRAY['urgent','high','normal','low'], t.priority), t.created_at DESC
			LIMIT 500`, web.Today(), p.Can(authz.WorkView), p.UserID, view, status, due, project, customer, lead, assignee, priority, label, q))
		for i := range rows {
			if rows[i].Labels == nil {
				rows[i].Labels = []string{}
			}
		}
		return httpx.List[Task]{Data: rows}, err
	})
}

// TaskSummary counts the caller's work; each count matches a /tasks filter.
type TaskSummary struct {
	MineOpen    int  `json:"mine_open" db:"mine_open"`
	MineOverdue int  `json:"mine_overdue" db:"mine_overdue"`
	MineToday   int  `json:"mine_due_today" db:"mine_due_today"`
	MineWeek    int  `json:"mine_due_week" db:"mine_due_week"`
	TeamOpen    int  `json:"team_open" db:"team_open"`
	TeamOverdue int  `json:"team_overdue" db:"team_overdue"`
	Unassigned  int  `json:"unassigned" db:"unassigned"`
	Done30d     int  `json:"done_30d" db:"done_30d"`
	Due30d      int  `json:"due_30d" db:"due_30d"`
	OnTime30d   int  `json:"on_time_30d" db:"on_time_30d"`
	TeamVisible bool `json:"team_visible" db:"-"`
}

func (h *Handler) taskSummary(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (TaskSummary, error) {
		s, err := database.One[TaskSummary](tx.Query(ctx, `
			SELECT count(*) FILTER (WHERE assignee_user_id = $2 AND status IN ('todo','in_progress','blocked')) AS mine_open,
			       count(*) FILTER (WHERE assignee_user_id = $2 AND status IN ('todo','in_progress','blocked') AND due_date < $1) AS mine_overdue,
			       count(*) FILTER (WHERE assignee_user_id = $2 AND status IN ('todo','in_progress','blocked') AND due_date = $1) AS mine_due_today,
			       count(*) FILTER (WHERE assignee_user_id = $2 AND status IN ('todo','in_progress','blocked') AND due_date BETWEEN $1 AND $1::date + 7) AS mine_due_week,
			       count(*) FILTER (WHERE $3 AND status IN ('todo','in_progress','blocked')) AS team_open,
			       count(*) FILTER (WHERE $3 AND status IN ('todo','in_progress','blocked') AND due_date < $1) AS team_overdue,
			       count(*) FILTER (WHERE $3 AND status IN ('todo','in_progress','blocked') AND assignee_user_id IS NULL) AS unassigned,
			       count(*) FILTER (WHERE ($3 OR assignee_user_id = $2) AND status = 'done' AND completed_at > now() - interval '30 days') AS done_30d,
			       count(*) FILTER (WHERE ($3 OR assignee_user_id = $2) AND status <> 'cancelled' AND due_date BETWEEN $1::date - 30 AND $1::date - 1) AS due_30d,
			       count(*) FILTER (WHERE ($3 OR assignee_user_id = $2) AND status = 'done' AND due_date BETWEEN $1::date - 30 AND $1::date - 1
			                          AND completed_at::date <= due_date) AS on_time_30d
			FROM tasks`, web.Today(), p.UserID, p.Can(authz.WorkView)))
		s.TeamVisible = p.Can(authz.WorkView)
		return s, err
	})
}

type TaskInput struct {
	Title          *string    `json:"title"`
	Description    *string    `json:"description"`
	Status         *string    `json:"status"`
	Priority       *string    `json:"priority"`
	AssigneeUserID *uuid.UUID `json:"assignee_user_id"`
	// Unassign clears the assignee (a null assignee_user_id means "unchanged").
	Unassign    bool       `json:"unassign"`
	StartDate   *web.Date  `json:"start_date"`
	DueDate     *web.Date  `json:"due_date"`
	ProjectID   *uuid.UUID `json:"project_id"`
	MilestoneID *uuid.UUID `json:"milestone_id"`
	CustomerID  *uuid.UUID `json:"customer_id"`
	LeadID      *uuid.UUID `json:"lead_id"`
	Labels      []string   `json:"labels"`
	Checklist   []string   `json:"checklist"`
	// Version is the version the caller edited; a stale version is rejected.
	Version *int `json:"version"`
}

func (in TaskInput) check(create bool) error {
	v := validate.V{}
	if create && in.Title == nil {
		v.Add("title", "is required")
	}
	if in.Title != nil {
		v.Required("title", strings.TrimSpace(*in.Title))
		v.MaxLen("title", *in.Title, 300)
	}
	if in.Status != nil {
		v.OneOf("status", *in.Status, "todo", "in_progress", "blocked", "done", "cancelled")
	}
	if in.Priority != nil {
		v.OneOf("priority", *in.Priority, "low", "normal", "high", "urgent")
	}
	if in.StartDate != nil && in.DueDate != nil && !in.StartDate.IsZero() && !in.DueDate.IsZero() && in.DueDate.Before(in.StartDate.Time) {
		v.Add("due_date", "must be on or after the start date")
	}
	if len(in.Labels) > 10 {
		v.Add("labels", "at most 10 labels")
	}
	if len(in.Checklist) > 50 {
		v.Add("checklist", "at most 50 items")
	}
	if f := v.Result(); f != nil {
		return httpx.Invalid(f)
	}
	return nil
}

func cleanLabels(in []string) []string {
	if in == nil {
		return nil
	}
	out, seen := []string{}, map[string]bool{}
	for _, l := range in {
		l = strings.ToLower(strings.TrimSpace(l))
		if l != "" && !seen[l] {
			seen[l] = true
			out = append(out, l)
		}
	}
	return out
}

// mayAssign: anyone may take a task themselves; giving work to someone else needs work.manage,
// or crm.manage for a follow-up on a lead or customer.
func mayAssign(p *authz.Principal, assignee *uuid.UUID, crmLinked bool) error {
	if assignee == nil || *assignee == p.UserID || p.Can(authz.WorkManage) || (crmLinked && p.Can(authz.CRMManage)) {
		return nil
	}
	return httpx.Forbidden("assigning work to someone else needs the work.manage permission")
}

// checkLinks confirms a milestone belongs to the task's project and that the caller may link
// the task to the records named.
func checkLinks(ctx context.Context, tx pgx.Tx, p *authz.Principal, project, milestone, customer, lead *uuid.UUID) error {
	if milestone != nil {
		var mp uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT project_id FROM milestones WHERE id = $1`, *milestone).Scan(&mp); err != nil {
			if database.NotFound(err) {
				return httpx.Invalid(map[string]string{"milestone_id": "is not a milestone of this business"})
			}
			return err
		}
		if project == nil || *project != mp {
			return httpx.Invalid(map[string]string{"milestone_id": "belongs to a different project"})
		}
	}
	if project != nil {
		if err := activity.CanSee(ctx, tx, p, "project", *project); err != nil {
			return err
		}
	}
	if (customer != nil || lead != nil) && !p.Can(authz.CRMView) && !p.Can(authz.SalesView) {
		return httpx.Forbidden("linking work to customers or leads needs CRM access")
	}
	return nil
}

func (h *Handler) createTask(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in TaskInput) (Task, error) {
		if err := in.check(true); err != nil {
			return Task{}, err
		}
		if in.AssigneeUserID == nil && !in.Unassign && !p.Can(authz.WorkManage) {
			in.AssigneeUserID = &p.UserID
		}
		if err := mayAssign(p, in.AssigneeUserID, in.CustomerID != nil || in.LeadID != nil); err != nil {
			return Task{}, err
		}
		if err := checkMemberField(ctx, tx, "assignee_user_id", in.AssigneeUserID); err != nil {
			return Task{}, err
		}
		if err := checkLinks(ctx, tx, p, in.ProjectID, in.MilestoneID, in.CustomerID, in.LeadID); err != nil {
			return Task{}, err
		}
		status, prio := "todo", "normal"
		if in.Status != nil {
			status = *in.Status
		}
		if status == "done" || status == "cancelled" {
			return Task{}, httpx.Invalid(map[string]string{"status": "a new task starts open"})
		}
		if in.Priority != nil {
			prio = *in.Priority
		}
		labels := cleanLabels(in.Labels)
		if labels == nil {
			labels = []string{}
		}
		number, _, err := numbering.Next(ctx, tx, p.BusinessID, "TASK")
		if err != nil {
			return Task{}, err
		}
		var id uuid.UUID
		err = tx.QueryRow(ctx, `INSERT INTO tasks (business_id, number, title, description, status, priority, assignee_user_id, start_date, due_date,
			project_id, milestone_id, customer_id, lead_id, labels, created_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
			p.BusinessID, number, strings.TrimSpace(*in.Title), in.Description, status, prio, in.AssigneeUserID, in.StartDate, in.DueDate,
			in.ProjectID, in.MilestoneID, in.CustomerID, in.LeadID, labels, p.UserID).Scan(&id)
		if pe, ok := database.PgError(err); ok && pe.Code == "23503" {
			return Task{}, httpx.Invalid(map[string]string{"project_id": "a linked record does not exist in this business"})
		}
		if err != nil {
			return Task{}, err
		}
		for i, item := range in.Checklist {
			if strings.TrimSpace(item) == "" {
				continue
			}
			if _, err := tx.Exec(ctx, `INSERT INTO task_checklist_items (business_id, task_id, label, position) VALUES ($1,$2,$3,$4)`,
				p.BusinessID, id, strings.TrimSpace(item), i+1); err != nil {
				return Task{}, err
			}
		}
		t, err := loadTask(ctx, tx, p, id)
		if err != nil {
			return t, err
		}
		if err := notifyAssigned(ctx, tx, t); err != nil {
			return t, err
		}
		return t, audit.Record(ctx, tx, "task.create", "task", id.String(), nil, t)
	})
}

func notifyAssigned(ctx context.Context, tx pgx.Tx, t Task) error {
	body := ""
	if t.DueDate != nil && !t.DueDate.IsZero() {
		body = "Due " + t.DueDate.Format("Mon 2 Jan")
	}
	if t.ProjectName != nil {
		body = strings.TrimPrefix(body+". Project: "+*t.ProjectName, ". ")
	}
	return notify.User(ctx, tx, t.AssigneeUserID, notify.Msg{Kind: "task.assigned", Title: "Task assigned to you: " + t.Title, Body: body,
		Link: "/work/tasks/" + t.ID.String(), EntityType: "task", EntityID: &t.ID})
}

func checkMemberField(ctx context.Context, tx pgx.Tx, field string, id *uuid.UUID) error {
	if id == nil {
		return nil
	}
	ok, err := notify.IsMember(ctx, tx, *id)
	if err != nil {
		return err
	}
	if !ok {
		return httpx.Invalid(map[string]string{field: "is not an active member of this business"})
	}
	return nil
}

// TaskDetail is a task with its checklist.
type TaskDetail struct {
	Task
	Checklist []ChecklistItem `json:"checklist"`
	CanEdit   bool            `json:"can_edit"`
}

type ChecklistItem struct {
	ID       uuid.UUID  `json:"id" db:"id"`
	Label    string     `json:"label" db:"label"`
	Position int        `json:"position" db:"position"`
	DoneAt   *time.Time `json:"done_at" db:"done_at"`
	DoneBy   *string    `json:"done_by_name" db:"done_by_name"`
}

func canEditTask(p *authz.Principal, t Task) bool {
	return p.Can(authz.WorkManage) || t.CreatedBy == p.UserID || (t.AssigneeUserID != nil && *t.AssigneeUserID == p.UserID)
}

func loadDetail(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID) (TaskDetail, error) {
	t, err := loadTask(ctx, tx, p, id)
	if err != nil {
		return TaskDetail{}, err
	}
	items, err := database.Collect[ChecklistItem](tx.Query(ctx, `SELECT ci.id, ci.label, ci.position, ci.done_at, u.full_name AS done_by_name
		FROM task_checklist_items ci LEFT JOIN users u ON u.id = ci.done_by WHERE ci.task_id = $1 ORDER BY ci.position, ci.label`, id))
	return TaskDetail{Task: t, Checklist: items, CanEdit: canEditTask(p, t)}, err
}

func (h *Handler) getTask(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (TaskDetail, error) {
		return loadDetail(ctx, tx, p, id)
	})
}

// updateTask edits a task. The assignee and creator may edit their own task; anyone else needs
// work.manage. A stale version (someone else saved first) is rejected rather than overwritten.
func (h *Handler) updateTask(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in TaskInput) (TaskDetail, error) {
		return applyUpdate(ctx, tx, p, id, in)
	})
}

func applyUpdate(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID, in TaskInput) (TaskDetail, error) {
	if err := in.check(false); err != nil {
		return TaskDetail{}, err
	}
	if _, err := tx.Exec(ctx, `SELECT 1 FROM tasks WHERE id = $1 FOR UPDATE`, id); err != nil {
		return TaskDetail{}, err
	}
	before, err := loadTask(ctx, tx, p, id)
	if err != nil {
		return TaskDetail{}, err
	}
	if !canEditTask(p, before) {
		return TaskDetail{}, httpx.Forbidden("only the assignee, the creator or someone with work.manage can change this task")
	}
	if in.Version != nil && *in.Version != before.Version {
		return TaskDetail{}, httpx.Conflict("stale_version", "someone else changed this task while you were editing; reload it and try again")
	}
	if in.AssigneeUserID != nil && (before.AssigneeUserID == nil || *before.AssigneeUserID != *in.AssigneeUserID) {
		if err := mayAssign(p, in.AssigneeUserID, before.CustomerID != nil || before.LeadID != nil || in.CustomerID != nil || in.LeadID != nil); err != nil {
			return TaskDetail{}, err
		}
		if err := checkMemberField(ctx, tx, "assignee_user_id", in.AssigneeUserID); err != nil {
			return TaskDetail{}, err
		}
	}
	project := before.ProjectID
	if in.ProjectID != nil {
		project = in.ProjectID
	}
	milestone := in.MilestoneID
	if milestone == nil && in.ProjectID == nil {
		milestone = nil
	}
	if err := checkLinks(ctx, tx, p, project, milestone, in.CustomerID, in.LeadID); err != nil {
		return TaskDetail{}, err
	}
	var labels []string
	if in.Labels != nil {
		labels = cleanLabels(in.Labels)
	}
	_, err = tx.Exec(ctx, `UPDATE tasks SET title = coalesce($2, title), description = coalesce($3, description),
		status = coalesce($4, status), priority = coalesce($5, priority),
		assignee_user_id = CASE WHEN $6 THEN NULL ELSE coalesce($7, assignee_user_id) END,
		start_date = coalesce($8, start_date), due_date = coalesce($9, due_date), project_id = coalesce($10, project_id),
		milestone_id = CASE WHEN $10::uuid IS NOT NULL AND $10 IS DISTINCT FROM project_id THEN $11 ELSE coalesce($11, milestone_id) END,
		customer_id = coalesce($12, customer_id), lead_id = coalesce($13, lead_id), labels = coalesce($14, labels),
		completed_at = CASE WHEN coalesce($4, status) = 'done' THEN coalesce(completed_at, now()) ELSE NULL END,
		completed_by = CASE WHEN coalesce($4, status) = 'done' THEN coalesce(completed_by, $15) ELSE NULL END,
		version = version + 1
		WHERE id = $1`, id, trimPtr(in.Title), in.Description, in.Status, in.Priority, in.Unassign, in.AssigneeUserID,
		in.StartDate, in.DueDate, in.ProjectID, in.MilestoneID, in.CustomerID, in.LeadID, labels, p.UserID)
	if pe, ok := database.PgError(err); ok && pe.Code == "23503" {
		return TaskDetail{}, httpx.Invalid(map[string]string{"project_id": "a linked record does not exist in this business"})
	}
	if err != nil {
		return TaskDetail{}, err
	}
	after, err := loadDetail(ctx, tx, p, id)
	if err != nil {
		return after, err
	}
	if in.AssigneeUserID != nil && (before.AssigneeUserID == nil || *before.AssigneeUserID != *in.AssigneeUserID) {
		if err := notifyAssigned(ctx, tx, after.Task); err != nil {
			return after, err
		}
	}
	action := "task.update"
	if before.Status != after.Status {
		switch after.Status {
		case "done":
			action = "task.complete"
			if err := notify.User(ctx, tx, &before.CreatedBy, notify.Msg{Kind: "task.completed", Title: "Task completed: " + after.Title,
				Link: "/work/tasks/" + id.String(), EntityType: "task", EntityID: &id}); err != nil {
				return after, err
			}
		case "cancelled":
			action = "task.cancel"
		default:
			if before.Status == "done" {
				action = "task.reopen"
			}
		}
	}
	return after, audit.Record(ctx, tx, action, "task", id.String(), before, after.Task)
}

func (h *Handler) completeTask(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (TaskDetail, error) {
		done := "done"
		return applyUpdate(ctx, tx, p, id, TaskInput{Status: &done})
	})
}

type ChecklistInput struct {
	Label *string `json:"label"`
	Done  *bool   `json:"done"`
}

func (h *Handler) addChecklistItem(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ChecklistInput) (TaskDetail, error) {
		if in.Label == nil || strings.TrimSpace(*in.Label) == "" {
			return TaskDetail{}, httpx.Invalid(map[string]string{"label": "is required"})
		}
		t, err := loadTask(ctx, tx, p, id)
		if err != nil {
			return TaskDetail{}, err
		}
		if !canEditTask(p, t) {
			return TaskDetail{}, httpx.Forbidden("only the assignee, the creator or someone with work.manage can change this task")
		}
		if _, err := tx.Exec(ctx, `INSERT INTO task_checklist_items (business_id, task_id, label, position)
			VALUES ($1,$2,$3,(SELECT coalesce(max(position),0)+1 FROM task_checklist_items WHERE task_id = $2))`, p.BusinessID, id, strings.TrimSpace(*in.Label)); err != nil {
			return TaskDetail{}, err
		}
		return loadDetail(ctx, tx, p, id)
	})
}

func checklistTask(ctx context.Context, tx pgx.Tx, p *authz.Principal, item uuid.UUID) (Task, error) {
	var task uuid.UUID
	if err := tx.QueryRow(ctx, `SELECT task_id FROM task_checklist_items WHERE id = $1`, item).Scan(&task); err != nil {
		if database.NotFound(err) {
			return Task{}, httpx.NotFound("checklist item")
		}
		return Task{}, err
	}
	t, err := loadTask(ctx, tx, p, task)
	if err != nil {
		return t, err
	}
	if !canEditTask(p, t) {
		return t, httpx.Forbidden("only the assignee, the creator or someone with work.manage can change this task")
	}
	return t, nil
}

func (h *Handler) updateChecklistItem(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ChecklistInput) (TaskDetail, error) {
		t, err := checklistTask(ctx, tx, p, id)
		if err != nil {
			return TaskDetail{}, err
		}
		if _, err := tx.Exec(ctx, `UPDATE task_checklist_items SET label = coalesce($2, label),
			done_at = CASE WHEN $3::bool IS NULL THEN done_at WHEN $3 THEN coalesce(done_at, now()) ELSE NULL END,
			done_by = CASE WHEN $3::bool IS NULL THEN done_by WHEN $3 THEN coalesce(done_by, $4) ELSE NULL END WHERE id = $1`,
			id, trimPtr(in.Label), in.Done, p.UserID); err != nil {
			return TaskDetail{}, err
		}
		return loadDetail(ctx, tx, p, t.ID)
	})
}

func (h *Handler) deleteChecklistItem(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, http.StatusNoContent, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		if _, err := checklistTask(ctx, tx, p, id); err != nil {
			return nil, err
		}
		_, err := tx.Exec(ctx, `DELETE FROM task_checklist_items WHERE id = $1`, id)
		return nil, err
	})
}

// ---------------------------------------------------------------------------------------------
// Projects: the delivery view
// ---------------------------------------------------------------------------------------------

type ProjectCard struct {
	ID              uuid.UUID  `json:"id" db:"id"`
	Code            string     `json:"code" db:"code"`
	Name            string     `json:"name" db:"name"`
	Description     *string    `json:"description" db:"description"`
	Status          string     `json:"status" db:"status"`
	CustomerID      *uuid.UUID `json:"customer_id" db:"customer_id"`
	CustomerName    *string    `json:"customer_name" db:"customer_name"`
	OwnerUserID     *uuid.UUID `json:"owner_user_id" db:"owner_user_id"`
	OwnerName       *string    `json:"owner_name" db:"owner_name"`
	StartDate       *web.Date  `json:"start_date" db:"start_date"`
	EndDate         *web.Date  `json:"end_date" db:"end_date"`
	TasksTotal      int        `json:"tasks_total" db:"tasks_total"`
	TasksDone       int        `json:"tasks_done" db:"tasks_done"`
	TasksOverdue    int        `json:"tasks_overdue" db:"tasks_overdue"`
	MilestonesTotal int        `json:"milestones_total" db:"milestones_total"`
	MilestonesDone  int        `json:"milestones_done" db:"milestones_done"`
	MilestonesLate  int        `json:"milestones_late" db:"milestones_late"`
	NextMilestone   *string    `json:"next_milestone" db:"next_milestone"`
	NextMilestoneOn *web.Date  `json:"next_milestone_date" db:"next_milestone_date"`
	Members         int        `json:"member_count" db:"member_count"`
	ProgressBP      *int64     `json:"progress_bp" db:"-"`
	Health          string     `json:"health" db:"-"`
	HealthReason    string     `json:"health_reason" db:"-"`
}

const projectSelect = `
	SELECT p.id, p.code, p.name, p.description, p.status, p.customer_id, c.name AS customer_name, p.owner_user_id, u.full_name AS owner_name,
	       p.start_date, p.end_date,
	       (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.status <> 'cancelled') AS tasks_total,
	       (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.status = 'done') AS tasks_done,
	       (SELECT count(*) FROM tasks t WHERE t.project_id = p.id AND t.status IN ('todo','in_progress','blocked') AND t.due_date < $1) AS tasks_overdue,
	       (SELECT count(*) FROM milestones m WHERE m.project_id = p.id) AS milestones_total,
	       (SELECT count(*) FROM milestones m WHERE m.project_id = p.id AND m.completed_at IS NOT NULL) AS milestones_done,
	       (SELECT count(*) FROM milestones m WHERE m.project_id = p.id AND m.completed_at IS NULL AND m.due_date < $1) AS milestones_late,
	       (SELECT m.name FROM milestones m WHERE m.project_id = p.id AND m.completed_at IS NULL ORDER BY m.due_date NULLS LAST, m.position LIMIT 1) AS next_milestone,
	       (SELECT m.due_date FROM milestones m WHERE m.project_id = p.id AND m.completed_at IS NULL ORDER BY m.due_date NULLS LAST, m.position LIMIT 1) AS next_milestone_date,
	       (SELECT count(*) FROM project_members pm WHERE pm.project_id = p.id) AS member_count
	FROM projects p LEFT JOIN customers c ON c.id = p.customer_id LEFT JOIN users u ON u.id = p.owner_user_id`

// fill derives progress and health. Progress is completed tasks over tasks not cancelled; it
// measures delivery, not money. Health: off track when past the end date or a milestone is late
// by more than its share; at risk when anything is overdue.
func (c *ProjectCard) fill(today time.Time) {
	if c.TasksTotal > 0 {
		bp := int64(c.TasksDone) * 10000 / int64(c.TasksTotal)
		c.ProgressBP = &bp
	}
	switch {
	case c.Status == "completed" || c.Status == "cancelled":
		c.Health, c.HealthReason = c.Status, ""
	case c.Status == "planned":
		c.Health, c.HealthReason = "not_started", "Not started"
	case c.Status == "on_hold":
		c.Health, c.HealthReason = "on_hold", "On hold"
	case c.EndDate != nil && !c.EndDate.IsZero() && c.EndDate.Before(today):
		c.Health, c.HealthReason = "off_track", "Past its end date of "+c.EndDate.Format("2 Jan 2006")
	case c.MilestonesLate > 0:
		c.Health, c.HealthReason = "at_risk", plural(c.MilestonesLate, "milestone", "milestones")+" past due"
	case c.TasksOverdue > 0:
		c.Health, c.HealthReason = "at_risk", plural(c.TasksOverdue, "task", "tasks")+" overdue"
	default:
		c.Health, c.HealthReason = "on_track", "Nothing overdue"
	}
}

func plural(n int, one, many string) string {
	if n == 1 {
		return "1 " + one
	}
	return itoa(n) + " " + many
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	s := ""
	neg := n < 0
	if neg {
		n = -n
	}
	for n > 0 {
		s = string(rune('0'+n%10)) + s
		n /= 10
	}
	if neg {
		s = "-" + s
	}
	return s
}

func (h *Handler) listProjects(w http.ResponseWriter, r *http.Request) {
	status, q, health := web.QString(r, "status"), web.QString(r, "q"), web.QString(r, "health")
	customer, err := web.QUUID(r, "customer_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	mine := web.QString(r, "mine") == "true"
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[ProjectCard], error) {
		if status == "" {
			status = "current"
		}
		all := p.Can(authz.WorkView) || p.Can(authz.OperationsView)
		rows, err := database.Collect[ProjectCard](tx.Query(ctx, projectSelect+`
			WHERE (($2 AND NOT $7) OR p.owner_user_id = $3 OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = $3)
			       OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.assignee_user_id = $3))
			  AND CASE $4 WHEN 'current' THEN p.status IN ('planned','active','on_hold') WHEN 'all' THEN true ELSE p.status = $4 END
			  AND ($5 = '' OR p.name ILIKE '%' || $5 || '%' OR p.code ILIKE '%' || $5 || '%')
			  AND ($6::uuid IS NULL OR p.customer_id = $6)
			ORDER BY CASE p.status WHEN 'active' THEN 0 WHEN 'on_hold' THEN 1 WHEN 'planned' THEN 2 ELSE 3 END, p.end_date NULLS LAST, p.code`,
			web.Today(), all, p.UserID, status, q, customer, mine))
		if err != nil {
			return httpx.List[ProjectCard]{}, err
		}
		out := make([]ProjectCard, 0, len(rows))
		for i := range rows {
			rows[i].fill(web.Today())
			if health == "" || rows[i].Health == health || (health == "attention" && (rows[i].Health == "at_risk" || rows[i].Health == "off_track")) {
				out = append(out, rows[i])
			}
		}
		return httpx.List[ProjectCard]{Data: out}, nil
	})
}

type ProjectInput struct {
	Code               *string     `json:"code"`
	Name               *string     `json:"name"`
	Description        *string     `json:"description"`
	Status             *string     `json:"status"`
	CustomerID         *uuid.UUID  `json:"customer_id"`
	OwnerUserID        *uuid.UUID  `json:"owner_user_id"`
	StartDate          *web.Date   `json:"start_date"`
	EndDate            *web.Date   `json:"end_date"`
	BudgetRevenueCents *int64      `json:"budget_revenue_cents"`
	BudgetCostCents    *int64      `json:"budget_cost_cents"`
	Members            []uuid.UUID `json:"members"`
}

func (in ProjectInput) check(p *authz.Principal, create bool) error {
	v := validate.V{}
	if create && in.Name == nil {
		v.Add("name", "is required")
	}
	if in.Name != nil {
		v.Required("name", strings.TrimSpace(*in.Name))
		v.MaxLen("name", *in.Name, 200)
	}
	if in.Status != nil {
		v.OneOf("status", *in.Status, "planned", "active", "on_hold", "completed", "cancelled")
	}
	if in.StartDate != nil && in.EndDate != nil && !in.StartDate.IsZero() && !in.EndDate.IsZero() && in.EndDate.Before(in.StartDate.Time) {
		v.Add("end_date", "must be on or after the start date")
	}
	if in.BudgetCostCents != nil {
		v.NonNegative("budget_cost_cents", *in.BudgetCostCents)
	}
	if in.BudgetRevenueCents != nil {
		v.NonNegative("budget_revenue_cents", *in.BudgetRevenueCents)
	}
	if f := v.Result(); f != nil {
		return httpx.Invalid(f)
	}
	if (in.BudgetCostCents != nil || in.BudgetRevenueCents != nil) && !p.Can(authz.OperationsManage) {
		return httpx.Forbidden("setting project budgets needs the operations.manage permission")
	}
	return nil
}

func (h *Handler) createProject(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ProjectInput) (ProjectDetail, error) {
		if err := in.check(p, true); err != nil {
			return ProjectDetail{}, err
		}
		if in.OwnerUserID == nil {
			in.OwnerUserID = &p.UserID
		}
		if err := checkMemberField(ctx, tx, "owner_user_id", in.OwnerUserID); err != nil {
			return ProjectDetail{}, err
		}
		if in.Code == nil || strings.TrimSpace(*in.Code) == "" {
			code, _, err := numbering.Next(ctx, tx, p.BusinessID, "PRJ")
			if err != nil {
				return ProjectDetail{}, err
			}
			in.Code = &code
		}
		status := "active"
		if in.Status != nil {
			status = *in.Status
		}
		var id uuid.UUID
		err := tx.QueryRow(ctx, `INSERT INTO projects (business_id, code, name, description, status, customer_id, owner_user_id, start_date, end_date,
			budget_revenue_cents, budget_cost_cents) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
			p.BusinessID, strings.TrimSpace(*in.Code), strings.TrimSpace(*in.Name), in.Description, status, in.CustomerID, in.OwnerUserID,
			in.StartDate, in.EndDate, in.BudgetRevenueCents, in.BudgetCostCents).Scan(&id)
		if database.IsUnique(err, "projects_business_id_code_key") {
			return ProjectDetail{}, httpx.Conflict("duplicate_code", "a project with that code already exists")
		}
		if pe, ok := database.PgError(err); ok && pe.Code == "23503" {
			return ProjectDetail{}, httpx.Invalid(map[string]string{"customer_id": "is not a customer of this business"})
		}
		if err != nil {
			return ProjectDetail{}, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO project_members (business_id, project_id, user_id, role) VALUES ($1,$2,$3,'lead')`, p.BusinessID, id, *in.OwnerUserID); err != nil {
			return ProjectDetail{}, err
		}
		for _, m := range in.Members {
			if err := checkMemberField(ctx, tx, "members", &m); err != nil {
				return ProjectDetail{}, err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO project_members (business_id, project_id, user_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, p.BusinessID, id, m); err != nil {
				return ProjectDetail{}, err
			}
		}
		d, err := loadProject(ctx, tx, p, id)
		if err != nil {
			return d, err
		}
		for _, m := range d.MemberList {
			if err := notify.User(ctx, tx, &m.UserID, notify.Msg{Kind: "project.member", Title: "You were added to project " + d.Name,
				Link: "/work/projects/" + id.String(), EntityType: "project", EntityID: &id}); err != nil {
				return d, err
			}
		}
		return d, audit.Record(ctx, tx, "project.create", "project", id.String(), nil, d.ProjectCard)
	})
}

type ProjectMember struct {
	UserID uuid.UUID `json:"user_id" db:"user_id"`
	Name   string    `json:"name" db:"name"`
	Email  string    `json:"email" db:"email"`
	Role   string    `json:"role" db:"role"`
	Open   int       `json:"open_tasks" db:"open_tasks"`
}

type Milestone struct {
	ID          uuid.UUID  `json:"id" db:"id"`
	ProjectID   uuid.UUID  `json:"project_id" db:"project_id"`
	Name        string     `json:"name" db:"name"`
	DueDate     *web.Date  `json:"due_date" db:"due_date"`
	CompletedAt *time.Time `json:"completed_at" db:"completed_at"`
	Position    int        `json:"position" db:"position"`
	TasksTotal  int        `json:"tasks_total" db:"tasks_total"`
	TasksDone   int        `json:"tasks_done" db:"tasks_done"`
	Late        bool       `json:"late" db:"late"`
}

// ProjectFinance is the money view of a project, from posted journal lines and open purchase
// orders. Present only for callers who may see operations or reports.
type ProjectFinance struct {
	BudgetRevenueCents *int64 `json:"budget_revenue_cents" db:"budget_revenue_cents"`
	BudgetCostCents    *int64 `json:"budget_cost_cents" db:"budget_cost_cents"`
	RevenueCents       int64  `json:"revenue_cents" db:"revenue_cents"`
	CostCents          int64  `json:"cost_cents" db:"cost_cents"`
	CommittedCents     int64  `json:"committed_cents" db:"committed_cents"`
	MarginCents        int64  `json:"margin_cents" db:"-"`
	MarginBP           *int64 `json:"margin_bp" db:"-"`
	Definition         string `json:"definition" db:"-"`
}

type ProjectDetail struct {
	ProjectCard
	MemberList []ProjectMember `json:"members"`
	Milestones []Milestone     `json:"milestones"`
	Finance    *ProjectFinance `json:"finance"`
	CanEdit    bool            `json:"can_edit"`
}

func loadProject(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID) (ProjectDetail, error) {
	if err := activity.CanSee(ctx, tx, p, "project", id); err != nil {
		return ProjectDetail{}, err
	}
	card, err := database.One[ProjectCard](tx.Query(ctx, projectSelect+` WHERE p.id = $2`, web.Today(), id))
	if err != nil {
		return ProjectDetail{}, err
	}
	card.fill(web.Today())
	d := ProjectDetail{ProjectCard: card}
	d.MemberList, err = database.Collect[ProjectMember](tx.Query(ctx, `
		SELECT m.user_id, u.full_name AS name, u.email, m.role,
		       (SELECT count(*) FROM tasks t WHERE t.project_id = m.project_id AND t.assignee_user_id = m.user_id AND t.status IN ('todo','in_progress','blocked')) AS open_tasks
		FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = $1 ORDER BY m.role, u.full_name`, id))
	if err != nil {
		return d, err
	}
	d.Milestones, err = database.Collect[Milestone](tx.Query(ctx, `
		SELECT m.id, m.project_id, m.name, m.due_date, m.completed_at, m.position,
		       (SELECT count(*) FROM tasks t WHERE t.milestone_id = m.id AND t.status <> 'cancelled') AS tasks_total,
		       (SELECT count(*) FROM tasks t WHERE t.milestone_id = m.id AND t.status = 'done') AS tasks_done,
		       coalesce(m.completed_at IS NULL AND m.due_date < $2, false) AS late
		FROM milestones m WHERE m.project_id = $1 ORDER BY m.due_date NULLS LAST, m.position, m.name`, id, web.Today()))
	if err != nil {
		return d, err
	}
	if p.Can(authz.OperationsView) || p.Can(authz.ReportsView) {
		f, err := database.One[ProjectFinance](tx.Query(ctx, `
			SELECT p.budget_revenue_cents, p.budget_cost_cents,
			       coalesce((SELECT sum(l.credit_cents - l.debit_cents) FROM journal_lines l JOIN accounts a ON a.id = l.account_id
			                 WHERE l.project_id = p.id AND a.type = 'revenue'), 0) AS revenue_cents,
			       coalesce((SELECT sum(l.debit_cents - l.credit_cents) FROM journal_lines l JOIN accounts a ON a.id = l.account_id
			                 WHERE l.project_id = p.id AND a.type = 'expense'), 0) AS cost_cents,
			       coalesce((SELECT sum(round((pl.quantity - pl.quantity_billed) * pl.unit_price_cents))
			                 FROM purchase_orders po JOIN purchase_order_lines pl ON pl.purchase_order_id = po.id
			                 WHERE po.project_id = p.id AND po.status IN ('approved','partially_received','received') AND pl.quantity > pl.quantity_billed), 0)::bigint AS committed_cents
			FROM projects p WHERE p.id = $1`, id))
		if err != nil {
			return d, err
		}
		f.MarginCents = f.RevenueCents - f.CostCents
		if f.RevenueCents > 0 {
			bp := f.MarginCents * 10000 / f.RevenueCents
			f.MarginBP = &bp
		}
		f.Definition = "Revenue and cost are posted journal lines tagged to this project (accrual basis, excluding VAT). Committed is the unbilled part of approved purchase orders for the project, excluding VAT. Cash received is not attributed to projects."
		d.Finance = &f
	}
	d.CanEdit = p.Can(authz.WorkManage) || (card.OwnerUserID != nil && *card.OwnerUserID == p.UserID)
	return d, nil
}

func (h *Handler) getProject(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (ProjectDetail, error) {
		return loadProject(ctx, tx, p, id)
	})
}

func (h *Handler) updateProject(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ProjectInput) (ProjectDetail, error) {
		if err := in.check(p, false); err != nil {
			return ProjectDetail{}, err
		}
		before, err := loadProject(ctx, tx, p, id)
		if err != nil {
			return before, err
		}
		if !before.CanEdit {
			return before, httpx.Forbidden("only the project owner or someone with work.manage can change this project")
		}
		if err := checkMemberField(ctx, tx, "owner_user_id", in.OwnerUserID); err != nil {
			return before, err
		}
		if _, err := tx.Exec(ctx, `UPDATE projects SET code = coalesce($2, code), name = coalesce($3, name), description = coalesce($4, description),
			status = coalesce($5, status), customer_id = coalesce($6, customer_id), owner_user_id = coalesce($7, owner_user_id),
			start_date = coalesce($8, start_date), end_date = coalesce($9, end_date),
			budget_revenue_cents = coalesce($10, budget_revenue_cents), budget_cost_cents = coalesce($11, budget_cost_cents) WHERE id = $1`,
			id, trimPtr(in.Code), trimPtr(in.Name), in.Description, in.Status, in.CustomerID, in.OwnerUserID, in.StartDate, in.EndDate,
			in.BudgetRevenueCents, in.BudgetCostCents); err != nil {
			if database.IsUnique(err, "projects_business_id_code_key") {
				return before, httpx.Conflict("duplicate_code", "a project with that code already exists")
			}
			return before, err
		}
		if in.OwnerUserID != nil {
			if _, err := tx.Exec(ctx, `INSERT INTO project_members (business_id, project_id, user_id, role) VALUES ($1,$2,$3,'lead')
				ON CONFLICT (project_id, user_id) DO UPDATE SET role = 'lead'`, p.BusinessID, id, *in.OwnerUserID); err != nil {
				return before, err
			}
		}
		after, err := loadProject(ctx, tx, p, id)
		if err != nil {
			return after, err
		}
		action := "project.update"
		if before.Status != after.Status && after.Status == "completed" {
			action = "project.complete"
		}
		return after, audit.Record(ctx, tx, action, "project", id.String(), before.ProjectCard, after.ProjectCard)
	})
}

type MemberInput struct {
	UserID uuid.UUID `json:"user_id"`
	Role   *string   `json:"role"`
}

func (h *Handler) addMember(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in MemberInput) (ProjectDetail, error) {
		role := "member"
		if in.Role != nil {
			v := validate.V{}
			v.OneOf("role", *in.Role, "lead", "member")
			if f := v.Result(); f != nil {
				return ProjectDetail{}, httpx.Invalid(f)
			}
			role = *in.Role
		}
		if err := checkMemberField(ctx, tx, "user_id", &in.UserID); err != nil {
			return ProjectDetail{}, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO project_members (business_id, project_id, user_id, role) VALUES ($1,$2,$3,$4)
			ON CONFLICT (project_id, user_id) DO UPDATE SET role = excluded.role`, p.BusinessID, id, in.UserID, role); err != nil {
			if pe, ok := database.PgError(err); ok && pe.Code == "23503" {
				return ProjectDetail{}, httpx.NotFound("project")
			}
			return ProjectDetail{}, err
		}
		d, err := loadProject(ctx, tx, p, id)
		if err != nil {
			return d, err
		}
		if err := notify.User(ctx, tx, &in.UserID, notify.Msg{Kind: "project.member", Title: "You were added to project " + d.Name,
			Link: "/work/projects/" + id.String(), EntityType: "project", EntityID: &id}); err != nil {
			return d, err
		}
		return d, audit.Record(ctx, tx, "project.member_add", "project", id.String(), nil, map[string]any{"user_id": in.UserID, "role": role})
	})
}

func (h *Handler) removeMember(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	user, err := web.ID(r, "userID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, http.StatusNoContent, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		tag, err := tx.Exec(ctx, `DELETE FROM project_members WHERE project_id = $1 AND user_id = $2`, id, user)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, httpx.NotFound("project member")
		}
		return nil, audit.Record(ctx, tx, "project.member_remove", "project", id.String(), map[string]any{"user_id": user}, nil)
	})
}

type MilestoneInput struct {
	Name      *string   `json:"name"`
	DueDate   *web.Date `json:"due_date"`
	Completed *bool     `json:"completed"`
	Position  *int      `json:"position"`
}

func mayEditProject(ctx context.Context, tx pgx.Tx, p *authz.Principal, project uuid.UUID) error {
	if err := activity.CanSee(ctx, tx, p, "project", project); err != nil {
		return err
	}
	if p.Can(authz.WorkManage) {
		return nil
	}
	var lead bool
	if err := tx.QueryRow(ctx, `SELECT owner_user_id = $2 OR EXISTS (SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 AND role = 'lead')
		FROM projects WHERE id = $1`, project, p.UserID).Scan(&lead); err != nil {
		return err
	}
	if !lead {
		return httpx.Forbidden("only a project lead or someone with work.manage can change milestones")
	}
	return nil
}

func (h *Handler) createMilestone(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in MilestoneInput) (Milestone, error) {
		if in.Name == nil || strings.TrimSpace(*in.Name) == "" {
			return Milestone{}, httpx.Invalid(map[string]string{"name": "is required"})
		}
		if err := mayEditProject(ctx, tx, p, id); err != nil {
			return Milestone{}, err
		}
		var mid uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO milestones (business_id, project_id, name, due_date, position)
			VALUES ($1,$2,$3,$4,coalesce($5,(SELECT coalesce(max(position),0)+1 FROM milestones WHERE project_id = $2))) RETURNING id`,
			p.BusinessID, id, strings.TrimSpace(*in.Name), in.DueDate, in.Position).Scan(&mid); err != nil {
			return Milestone{}, err
		}
		m, err := loadMilestone(ctx, tx, mid)
		if err != nil {
			return m, err
		}
		return m, audit.Record(ctx, tx, "milestone.create", "milestone", mid.String(), nil, m)
	})
}

func loadMilestone(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Milestone, error) {
	m, err := database.One[Milestone](tx.Query(ctx, `
		SELECT m.id, m.project_id, m.name, m.due_date, m.completed_at, m.position,
		       (SELECT count(*) FROM tasks t WHERE t.milestone_id = m.id AND t.status <> 'cancelled') AS tasks_total,
		       (SELECT count(*) FROM tasks t WHERE t.milestone_id = m.id AND t.status = 'done') AS tasks_done,
		       coalesce(m.completed_at IS NULL AND m.due_date < $2, false) AS late
		FROM milestones m WHERE m.id = $1`, id, web.Today()))
	if database.NotFound(err) {
		return m, httpx.NotFound("milestone")
	}
	return m, err
}

func (h *Handler) updateMilestone(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in MilestoneInput) (Milestone, error) {
		before, err := loadMilestone(ctx, tx, id)
		if err != nil {
			return before, err
		}
		if err := mayEditProject(ctx, tx, p, before.ProjectID); err != nil {
			return before, err
		}
		if _, err := tx.Exec(ctx, `UPDATE milestones SET name = coalesce($2, name), due_date = coalesce($3, due_date), position = coalesce($4, position),
			completed_at = CASE WHEN $5::bool IS NULL THEN completed_at WHEN $5 THEN coalesce(completed_at, now()) ELSE NULL END WHERE id = $1`,
			id, trimPtr(in.Name), in.DueDate, in.Position, in.Completed); err != nil {
			return before, err
		}
		after, err := loadMilestone(ctx, tx, id)
		if err != nil {
			return after, err
		}
		action := "milestone.update"
		if before.CompletedAt == nil && after.CompletedAt != nil {
			action = "milestone.complete"
		}
		return after, audit.Record(ctx, tx, action, "milestone", id.String(), before, after)
	})
}

func (h *Handler) deleteMilestone(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, http.StatusNoContent, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		before, err := loadMilestone(ctx, tx, id)
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM milestones WHERE id = $1`, id); err != nil {
			return nil, err
		}
		return nil, audit.Record(ctx, tx, "milestone.delete", "milestone", id.String(), before, nil)
	})
}

func trimPtr(s *string) *string {
	if s == nil {
		return nil
	}
	t := strings.TrimSpace(*s)
	return &t
}
