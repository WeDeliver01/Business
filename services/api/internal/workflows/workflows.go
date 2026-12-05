// Package workflows runs repeatable processes: a template lists steps, a run copies them with
// assignees and due dates, and people complete them with evidence where the template asks for
// it. Onboarding and offboarding checklists are runs whose subject is an employee. This is a
// checklist engine, not a general process designer.
package workflows

import (
	"context"
	"encoding/json"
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
	manage := authz.Require(authz.WorkflowsManage)
	r.With(member).Get("/workflow-templates", h.listTemplates)
	r.With(manage).Post("/workflow-templates", h.createTemplate)
	r.With(member).Get("/workflow-templates/{id}", h.getTemplate)
	r.With(manage).Patch("/workflow-templates/{id}", h.updateTemplate)
	r.With(member).Get("/workflow-runs", h.listRuns)
	r.With(member).Post("/workflow-runs", h.startRun)
	r.With(member).Get("/workflow-runs/{id}", h.getRun)
	r.With(member).Post("/workflow-runs/{id}/steps/{stepID}/complete", h.completeStep)
	r.With(member).Post("/workflow-runs/{id}/cancel", h.cancelRun)
}

// Categories anyone may run for themselves: routine checklists such as opening and closing.
var selfService = map[string]bool{"operations": true, "quality": true, "safety": true, "administration": true}

var categories = []string{"onboarding", "offboarding", "operations", "quality", "safety", "administration", "sales", "other"}

// StepSpec is one step of a template. AssignTo is "starter", "subject" (the employee, or the
// project or customer owner), "owner" (the run's owner), "unassigned" or a user id.
type StepSpec struct {
	Title            string `json:"title"`
	Description      string `json:"description,omitempty"`
	AssignTo         string `json:"assign_to"`
	OffsetDays       int    `json:"offset_days"`
	RequiresEvidence bool   `json:"requires_evidence"`
}

type Template struct {
	ID          uuid.UUID  `json:"id" db:"id"`
	Name        string     `json:"name" db:"name"`
	Description *string    `json:"description" db:"description"`
	Category    string     `json:"category" db:"category"`
	Steps       []StepSpec `json:"steps" db:"steps"`
	IsActive    bool       `json:"is_active" db:"is_active"`
	Runs        int        `json:"run_count" db:"run_count"`
	ActiveRuns  int        `json:"active_runs" db:"active_runs"`
	CreatedAt   time.Time  `json:"created_at" db:"created_at"`
}

const templateSelect = `SELECT t.id, t.name, t.description, t.category, t.steps, t.is_active, t.created_at,
	(SELECT count(*) FROM workflow_runs r WHERE r.template_id = t.id) AS run_count,
	(SELECT count(*) FROM workflow_runs r WHERE r.template_id = t.id AND r.status = 'active') AS active_runs
	FROM workflow_templates t`

func (h *Handler) listTemplates(w http.ResponseWriter, r *http.Request) {
	category := web.QString(r, "category")
	all := web.QString(r, "include_archived") == "true"
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Template], error) {
		rows, err := database.Collect[Template](tx.Query(ctx, templateSelect+` WHERE ($1 = '' OR t.category = $1) AND ($2 OR t.is_active) ORDER BY t.category, t.name`, category, all))
		return httpx.List[Template]{Data: rows}, err
	})
}

func (h *Handler) getTemplate(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Template, error) {
		t, err := database.One[Template](tx.Query(ctx, templateSelect+` WHERE t.id = $1`, id))
		if database.NotFound(err) {
			return t, httpx.NotFound("workflow template")
		}
		return t, err
	})
}

type TemplateInput struct {
	Name        *string    `json:"name"`
	Description *string    `json:"description"`
	Category    *string    `json:"category"`
	Steps       []StepSpec `json:"steps"`
	IsActive    *bool      `json:"is_active"`
}

func (in TemplateInput) check(create bool) error {
	v := validate.V{}
	if create && in.Name == nil {
		v.Add("name", "is required")
	}
	if in.Name != nil {
		v.Required("name", strings.TrimSpace(*in.Name))
	}
	if create && in.Category == nil {
		v.Add("category", "is required")
	}
	if in.Category != nil {
		v.OneOf("category", *in.Category, categories...)
	}
	if create && len(in.Steps) == 0 {
		v.Add("steps", "add at least one step")
	}
	if len(in.Steps) > 100 {
		v.Add("steps", "at most 100 steps")
	}
	for i, s := range in.Steps {
		if strings.TrimSpace(s.Title) == "" {
			v.Add("steps", "step "+itoa(i+1)+" needs a title")
		}
		if s.OffsetDays < 0 || s.OffsetDays > 365 {
			v.Add("steps", "step "+itoa(i+1)+": days after start must be 0 to 365")
		}
		switch s.AssignTo {
		case "", "starter", "subject", "owner", "unassigned":
		default:
			if _, err := uuid.Parse(s.AssignTo); err != nil {
				v.Add("steps", "step "+itoa(i+1)+": assign to starter, subject, owner, unassigned or a member")
			}
		}
	}
	if f := v.Result(); f != nil {
		return httpx.Invalid(f)
	}
	return nil
}

func normalise(steps []StepSpec) []StepSpec {
	out := make([]StepSpec, 0, len(steps))
	for _, s := range steps {
		s.Title, s.Description = strings.TrimSpace(s.Title), strings.TrimSpace(s.Description)
		if s.AssignTo == "" {
			s.AssignTo = "owner"
		}
		out = append(out, s)
	}
	return out
}

func (h *Handler) createTemplate(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in TemplateInput) (Template, error) {
		if err := in.check(true); err != nil {
			return Template{}, err
		}
		steps, _ := json.Marshal(normalise(in.Steps))
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO workflow_templates (business_id, name, description, category, steps, created_by)
			VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, p.BusinessID, strings.TrimSpace(*in.Name), in.Description, *in.Category, steps, p.UserID).Scan(&id); err != nil {
			return Template{}, err
		}
		t, err := database.One[Template](tx.Query(ctx, templateSelect+` WHERE t.id = $1`, id))
		if err != nil {
			return t, err
		}
		return t, audit.Record(ctx, tx, "workflow_template.create", "workflow_template", id.String(), nil, t)
	})
}

// updateTemplate changes future runs only; runs already started keep their own copy of the steps.
func (h *Handler) updateTemplate(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in TemplateInput) (Template, error) {
		if err := in.check(false); err != nil {
			return Template{}, err
		}
		before, err := database.One[Template](tx.Query(ctx, templateSelect+` WHERE t.id = $1`, id))
		if database.NotFound(err) {
			return before, httpx.NotFound("workflow template")
		}
		if err != nil {
			return before, err
		}
		var steps []byte
		if in.Steps != nil {
			if len(in.Steps) == 0 {
				return before, httpx.Invalid(map[string]string{"steps": "add at least one step"})
			}
			steps, _ = json.Marshal(normalise(in.Steps))
		}
		if _, err := tx.Exec(ctx, `UPDATE workflow_templates SET name = coalesce($2, name), description = coalesce($3, description),
			category = coalesce($4, category), steps = coalesce($5, steps), is_active = coalesce($6, is_active) WHERE id = $1`,
			id, trimPtr(in.Name), in.Description, in.Category, steps, in.IsActive); err != nil {
			return before, err
		}
		after, err := database.One[Template](tx.Query(ctx, templateSelect+` WHERE t.id = $1`, id))
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "workflow_template.update", "workflow_template", id.String(), before, after)
	})
}

// ---------------------------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------------------------

type Run struct {
	ID           uuid.UUID  `json:"id" db:"id"`
	Number       string     `json:"number" db:"number"`
	TemplateID   *uuid.UUID `json:"template_id" db:"template_id"`
	Name         string     `json:"name" db:"name"`
	Category     string     `json:"category" db:"category"`
	Status       string     `json:"status" db:"status"`
	SubjectType  *string    `json:"subject_type" db:"subject_type"`
	SubjectID    *uuid.UUID `json:"subject_id" db:"subject_id"`
	SubjectName  *string    `json:"subject_name" db:"subject_name"`
	OwnerUserID  *uuid.UUID `json:"owner_user_id" db:"owner_user_id"`
	OwnerName    *string    `json:"owner_name" db:"owner_name"`
	DueDate      *web.Date  `json:"due_date" db:"due_date"`
	StartedBy    uuid.UUID  `json:"started_by" db:"started_by"`
	StartedAt    time.Time  `json:"started_at" db:"started_at"`
	CompletedAt  *time.Time `json:"completed_at" db:"completed_at"`
	StepsTotal   int        `json:"steps_total" db:"steps_total"`
	StepsDone    int        `json:"steps_done" db:"steps_done"`
	StepsOverdue int        `json:"steps_overdue" db:"steps_overdue"`
}

const runSelect = `
	SELECT r.id, r.number, r.template_id, r.name, r.category, r.status, r.subject_type, r.subject_id,
	       CASE r.subject_type WHEN 'employee' THEN (SELECT full_name FROM employees WHERE id = r.subject_id)
	                           WHEN 'project' THEN (SELECT code || ' ' || name FROM projects WHERE id = r.subject_id)
	                           WHEN 'customer' THEN (SELECT name FROM customers WHERE id = r.subject_id)
	                           WHEN 'asset' THEN (SELECT tag || ' ' || name FROM asset_register WHERE id = r.subject_id) END AS subject_name,
	       r.owner_user_id, u.full_name AS owner_name, r.due_date, r.started_by, r.started_at, r.completed_at,
	       (SELECT count(*) FROM workflow_run_steps s WHERE s.run_id = r.id) AS steps_total,
	       (SELECT count(*) FROM workflow_run_steps s WHERE s.run_id = r.id AND s.status <> 'pending') AS steps_done,
	       (SELECT count(*) FROM workflow_run_steps s WHERE s.run_id = r.id AND s.status = 'pending' AND s.due_date < $1) AS steps_overdue
	FROM workflow_runs r LEFT JOIN users u ON u.id = r.owner_user_id`

func (h *Handler) listRuns(w http.ResponseWriter, r *http.Request) {
	status, category, subjectType := web.QString(r, "status"), web.QString(r, "category"), web.QString(r, "subject_type")
	subject, err := web.QUUID(r, "subject_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	mine := web.QString(r, "mine") == "true"
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Run], error) {
		if status == "" {
			status = "active"
		}
		all := (p.Can(authz.WorkflowsManage) || p.Can(authz.WorkView)) && !mine
		rows, err := database.Collect[Run](tx.Query(ctx, runSelect+`
			WHERE ($2 OR r.started_by = $3 OR r.owner_user_id = $3
			       OR EXISTS (SELECT 1 FROM workflow_run_steps s WHERE s.run_id = r.id AND s.assignee_user_id = $3))
			  AND ($4 = 'all' OR r.status = $4) AND ($5 = '' OR r.category = $5)
			  AND ($6 = '' OR r.subject_type = $6) AND ($7::uuid IS NULL OR r.subject_id = $7)
			ORDER BY r.status, r.due_date NULLS LAST, r.started_at DESC LIMIT 300`, web.Today(), all, p.UserID, status, category, subjectType, subject))
		return httpx.List[Run]{Data: rows}, err
	})
}

type Step struct {
	ID               uuid.UUID  `json:"id" db:"id"`
	Position         int        `json:"position" db:"position"`
	Title            string     `json:"title" db:"title"`
	Description      *string    `json:"description" db:"description"`
	AssigneeUserID   *uuid.UUID `json:"assignee_user_id" db:"assignee_user_id"`
	AssigneeName     *string    `json:"assignee_name" db:"assignee_name"`
	DueDate          *web.Date  `json:"due_date" db:"due_date"`
	RequiresEvidence bool       `json:"requires_evidence" db:"requires_evidence"`
	Status           string     `json:"status" db:"status"`
	Evidence         *string    `json:"evidence" db:"evidence"`
	CompletedByName  *string    `json:"completed_by_name" db:"completed_by_name"`
	CompletedAt      *time.Time `json:"completed_at" db:"completed_at"`
	Overdue          bool       `json:"overdue" db:"overdue"`
	CanComplete      bool       `json:"can_complete" db:"-"`
}

type RunDetail struct {
	Run
	Steps     []Step `json:"steps"`
	CanManage bool   `json:"can_manage"`
}

func loadRun(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID) (RunDetail, error) {
	if err := activity.CanSee(ctx, tx, p, "workflow_run", id); err != nil {
		return RunDetail{}, err
	}
	run, err := database.One[Run](tx.Query(ctx, runSelect+` WHERE r.id = $2`, web.Today(), id))
	if err != nil {
		return RunDetail{}, err
	}
	steps, err := database.Collect[Step](tx.Query(ctx, `
		SELECT s.id, s.position, s.title, s.description, s.assignee_user_id, u.full_name AS assignee_name, s.due_date, s.requires_evidence,
		       s.status, s.evidence, cu.full_name AS completed_by_name, s.completed_at, coalesce(s.status = 'pending' AND s.due_date < $2, false) AS overdue
		FROM workflow_run_steps s LEFT JOIN users u ON u.id = s.assignee_user_id LEFT JOIN users cu ON cu.id = s.completed_by
		WHERE s.run_id = $1 ORDER BY s.position`, id, web.Today()))
	if err != nil {
		return RunDetail{}, err
	}
	d := RunDetail{Run: run, Steps: steps}
	d.CanManage = p.Can(authz.WorkflowsManage) || run.StartedBy == p.UserID || (run.OwnerUserID != nil && *run.OwnerUserID == p.UserID)
	for i := range d.Steps {
		s := &d.Steps[i]
		s.CanComplete = run.Status == "active" && s.Status == "pending" && (d.CanManage || (s.AssigneeUserID != nil && *s.AssigneeUserID == p.UserID))
	}
	return d, nil
}

func (h *Handler) getRun(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (RunDetail, error) {
		return loadRun(ctx, tx, p, id)
	})
}

type StartInput struct {
	TemplateID  uuid.UUID  `json:"template_id"`
	Name        *string    `json:"name"`
	SubjectType *string    `json:"subject_type"`
	SubjectID   *uuid.UUID `json:"subject_id"`
	OwnerUserID *uuid.UUID `json:"owner_user_id"`
	StartDate   *web.Date  `json:"start_date"`
}

func (h *Handler) startRun(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in StartInput) (RunDetail, error) {
		id, err := Start(ctx, tx, p, in)
		if err != nil {
			return RunDetail{}, err
		}
		return loadRun(ctx, tx, p, id)
	})
}

// Start creates a run from a template: the steps are copied, assigned and dated from the start
// date. Other modules call it, for example to begin an employee's onboarding.
func Start(ctx context.Context, tx pgx.Tx, p *authz.Principal, in StartInput) (uuid.UUID, error) {
	t, err := database.One[Template](tx.Query(ctx, templateSelect+` WHERE t.id = $1`, in.TemplateID))
	if database.NotFound(err) {
		return uuid.Nil, httpx.Invalid(map[string]string{"template_id": "is not a workflow template of this business"})
	}
	if err != nil {
		return uuid.Nil, err
	}
	if !t.IsActive {
		return uuid.Nil, httpx.Invalid(map[string]string{"template_id": "is archived"})
	}
	owner := in.OwnerUserID
	if owner == nil {
		owner = &p.UserID
	}
	if !p.Can(authz.WorkflowsManage) && !(selfService[t.Category] && *owner == p.UserID && in.SubjectType == nil) {
		return uuid.Nil, httpx.Forbidden("starting this workflow needs the workflows.manage permission")
	}
	if ok, err := notify.IsMember(ctx, tx, *owner); err != nil || !ok {
		if err != nil {
			return uuid.Nil, err
		}
		return uuid.Nil, httpx.Invalid(map[string]string{"owner_user_id": "is not an active member of this business"})
	}
	if (in.SubjectType == nil) != (in.SubjectID == nil) {
		return uuid.Nil, httpx.Invalid(map[string]string{"subject_id": "give both subject_type and subject_id, or neither"})
	}
	var subjectUser *uuid.UUID
	if in.SubjectType != nil {
		var q string
		switch *in.SubjectType {
		case "employee":
			q = `SELECT user_id FROM employees WHERE id = $1`
		case "project":
			q = `SELECT owner_user_id FROM projects WHERE id = $1`
		case "customer":
			q = `SELECT owner_user_id FROM customers WHERE id = $1`
		case "asset":
			q = `SELECT e.user_id FROM asset_register a LEFT JOIN employees e ON e.id = a.custodian_id WHERE a.id = $1`
		default:
			return uuid.Nil, httpx.Invalid(map[string]string{"subject_type": "must be employee, project, customer or asset"})
		}
		if err := tx.QueryRow(ctx, q, *in.SubjectID).Scan(&subjectUser); err != nil {
			if database.NotFound(err) {
				return uuid.Nil, httpx.Invalid(map[string]string{"subject_id": "does not exist in this business"})
			}
			return uuid.Nil, err
		}
	}
	start := web.Today()
	if in.StartDate != nil && !in.StartDate.IsZero() {
		start = in.StartDate.Time
	}
	name := t.Name
	if in.Name != nil && strings.TrimSpace(*in.Name) != "" {
		name = strings.TrimSpace(*in.Name)
	}
	maxOffset := 0
	for _, s := range t.Steps {
		if s.OffsetDays > maxOffset {
			maxOffset = s.OffsetDays
		}
	}
	number, _, err := numbering.Next(ctx, tx, p.BusinessID, "RUN")
	if err != nil {
		return uuid.Nil, err
	}
	var id uuid.UUID
	if err := tx.QueryRow(ctx, `INSERT INTO workflow_runs (business_id, number, template_id, name, category, subject_type, subject_id, owner_user_id, due_date, started_by)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, p.BusinessID, number, t.ID, name, t.Category, in.SubjectType, in.SubjectID, owner,
		start.AddDate(0, 0, maxOffset), p.UserID).Scan(&id); err != nil {
		return uuid.Nil, err
	}
	notified := map[uuid.UUID]bool{}
	for i, s := range t.Steps {
		var assignee *uuid.UUID
		switch s.AssignTo {
		case "starter":
			assignee = &p.UserID
		case "subject":
			assignee = subjectUser
		case "owner", "":
			assignee = owner
		case "unassigned":
		default:
			if u, err := uuid.Parse(s.AssignTo); err == nil {
				if ok, err := notify.IsMember(ctx, tx, u); err == nil && ok {
					assignee = &u
				} else {
					assignee = owner
				}
			}
		}
		if _, err := tx.Exec(ctx, `INSERT INTO workflow_run_steps (business_id, run_id, position, title, description, assignee_user_id, due_date, requires_evidence)
			VALUES ($1,$2,$3,$4,nullif($5,''),$6,$7,$8)`, p.BusinessID, id, i+1, s.Title, s.Description, assignee,
			start.AddDate(0, 0, s.OffsetDays), s.RequiresEvidence); err != nil {
			return uuid.Nil, err
		}
		if assignee != nil && !notified[*assignee] {
			notified[*assignee] = true
			if err := notify.User(ctx, tx, assignee, notify.Msg{Kind: "workflow.step", Title: "Checklist steps for you: " + name,
				Link: "/checklists/" + id.String(), EntityType: "workflow_run", EntityID: &id}); err != nil {
				return uuid.Nil, err
			}
		}
	}
	return id, audit.Record(ctx, tx, "workflow_run.start", "workflow_run", id.String(), nil, map[string]any{"number": number, "name": name, "template": t.Name})
}

type StepInput struct {
	Evidence *string `json:"evidence"`
	Skip     bool    `json:"skip"`
}

// completeStep marks a step done (or skipped, by the run's manager). When no step is pending the
// run completes.
func (h *Handler) completeStep(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	stepID, err := web.ID(r, "stepID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in StepInput) (RunDetail, error) {
		if _, err := tx.Exec(ctx, `SELECT 1 FROM workflow_runs WHERE id = $1 FOR UPDATE`, id); err != nil {
			return RunDetail{}, err
		}
		d, err := loadRun(ctx, tx, p, id)
		if err != nil {
			return d, err
		}
		var step *Step
		for i := range d.Steps {
			if d.Steps[i].ID == stepID {
				step = &d.Steps[i]
			}
		}
		if step == nil {
			return d, httpx.NotFound("step")
		}
		if d.Status != "active" {
			return d, httpx.Conflict("run_closed", "this checklist is %s", d.Status)
		}
		if step.Status != "pending" {
			return d, httpx.Conflict("step_closed", "this step is already %s", step.Status)
		}
		if !step.CanComplete {
			return d, httpx.Forbidden("only the step's assignee or the checklist's owner can complete it")
		}
		status := "done"
		if in.Skip {
			if !d.CanManage {
				return d, httpx.Forbidden("only the checklist's owner can skip a step")
			}
			if in.Evidence == nil || strings.TrimSpace(*in.Evidence) == "" {
				return d, httpx.Invalid(map[string]string{"evidence": "say why the step is skipped"})
			}
			status = "skipped"
		} else if step.RequiresEvidence && (in.Evidence == nil || strings.TrimSpace(*in.Evidence) == "") {
			return d, httpx.Invalid(map[string]string{"evidence": "this step needs evidence: what was done, a reading or a reference"})
		}
		if _, err := tx.Exec(ctx, `UPDATE workflow_run_steps SET status = $2, evidence = $3, completed_by = $4, completed_at = now() WHERE id = $1`,
			stepID, status, trimPtr(in.Evidence), p.UserID); err != nil {
			return d, err
		}
		var pending int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM workflow_run_steps WHERE run_id = $1 AND status = 'pending'`, id).Scan(&pending); err != nil {
			return d, err
		}
		if pending == 0 {
			if _, err := tx.Exec(ctx, `UPDATE workflow_runs SET status = 'completed', completed_at = now() WHERE id = $1`, id); err != nil {
				return d, err
			}
			if err := notify.User(ctx, tx, d.OwnerUserID, notify.Msg{Kind: "workflow.completed", Title: "Checklist completed: " + d.Name,
				Link: "/checklists/" + id.String(), EntityType: "workflow_run", EntityID: &id}); err != nil {
				return d, err
			}
			if d.SubjectType != nil && *d.SubjectType == "employee" && d.Category == "onboarding" {
				if _, err := tx.Exec(ctx, `UPDATE employees SET status = 'active' WHERE id = $1 AND status = 'onboarding'`, d.SubjectID); err != nil {
					return d, err
				}
			}
		}
		after, err := loadRun(ctx, tx, p, id)
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "workflow_run.step", "workflow_run", id.String(), nil,
			map[string]any{"number": d.Number, "step": step.Title, "status": status, "evidence": in.Evidence})
	})
}

type CancelInput struct {
	Reason string `json:"reason"`
}

func (h *Handler) cancelRun(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in CancelInput) (RunDetail, error) {
		d, err := loadRun(ctx, tx, p, id)
		if err != nil {
			return d, err
		}
		if !d.CanManage {
			return d, httpx.Forbidden("only the checklist's owner can cancel it")
		}
		if d.Status != "active" {
			return d, httpx.Conflict("run_closed", "this checklist is already %s", d.Status)
		}
		if strings.TrimSpace(in.Reason) == "" {
			return d, httpx.Invalid(map[string]string{"reason": "say why the checklist is cancelled"})
		}
		if _, err := tx.Exec(ctx, `UPDATE workflow_runs SET status = 'cancelled' WHERE id = $1`, id); err != nil {
			return d, err
		}
		after, err := loadRun(ctx, tx, p, id)
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "workflow_run.cancel", "workflow_run", id.String(), map[string]any{"status": d.Status},
			map[string]any{"number": d.Number, "status": "cancelled", "reason": in.Reason})
	})
}

func itoa(n int) string {
	b, _ := json.Marshal(n)
	return string(b)
}

func trimPtr(s *string) *string {
	if s == nil {
		return nil
	}
	t := strings.TrimSpace(*s)
	return &t
}
