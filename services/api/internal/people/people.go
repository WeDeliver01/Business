// Package people keeps the team directory, employment records and leave. It holds no salary,
// tax or identity numbers: payroll is a separate domain with tighter access. Leave days count
// weekdays only; public holidays are not deducted automatically.
package people

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/notify"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
	"github.com/wedeliver01/business-os/services/api/internal/workflows"
)

type Handler struct{ db *database.DB }

func NewHandler(db *database.DB) *Handler { return &Handler{db: db} }

func (h *Handler) Routes(r chi.Router) {
	member := authz.Require(authz.DashboardView)
	view := authz.Require(authz.TeamView)
	manage := authz.Require(authz.TeamManage)
	r.With(view).Get("/teams", h.listTeams)
	r.With(manage).Post("/teams", h.createTeam)
	r.With(manage).Patch("/teams/{id}", h.updateTeam)
	r.With(view).Get("/employees", h.listEmployees)
	r.With(manage).Post("/employees", h.createEmployee)
	r.With(member).Get("/employees/me", h.me)
	r.With(member).Get("/employees/{id}", h.getEmployee)
	r.With(manage).Patch("/employees/{id}", h.updateEmployee)
	r.With(member).Get("/leave-requests", h.listLeave)
	r.With(member).Post("/leave-requests", h.requestLeave)
	r.With(member).Post("/leave-requests/{id}/decide", h.decideLeave)
	r.With(member).Post("/leave-requests/{id}/cancel", h.cancelLeave)
	r.With(member).Get("/leave-calendar", h.calendar)
}

// ---------------------------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------------------------

type Team struct {
	ID          uuid.UUID `json:"id" db:"id"`
	Name        string    `json:"name" db:"name"`
	Description *string   `json:"description" db:"description"`
	IsActive    bool      `json:"is_active" db:"is_active"`
	Members     int       `json:"member_count" db:"member_count"`
	CreatedAt   time.Time `json:"created_at" db:"created_at"`
}

const teamSelect = `SELECT t.id, t.name, t.description, t.is_active, t.created_at,
	(SELECT count(*) FROM employees e WHERE e.team_id = t.id AND e.status <> 'former') AS member_count FROM teams t`

func (h *Handler) listTeams(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Team], error) {
		rows, err := database.Collect[Team](tx.Query(ctx, teamSelect+` ORDER BY t.is_active DESC, t.name`))
		return httpx.List[Team]{Data: rows}, err
	})
}

type TeamInput struct {
	Name        *string `json:"name"`
	Description *string `json:"description"`
	IsActive    *bool   `json:"is_active"`
}

func (h *Handler) createTeam(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in TeamInput) (Team, error) {
		if in.Name == nil || strings.TrimSpace(*in.Name) == "" {
			return Team{}, httpx.Invalid(map[string]string{"name": "is required"})
		}
		var id uuid.UUID
		err := tx.QueryRow(ctx, `INSERT INTO teams (business_id, name, description) VALUES ($1,$2,$3) RETURNING id`,
			p.BusinessID, strings.TrimSpace(*in.Name), in.Description).Scan(&id)
		if database.IsUnique(err, "") {
			return Team{}, httpx.Conflict("duplicate", "a team with this name already exists")
		}
		if err != nil {
			return Team{}, err
		}
		t, err := database.One[Team](tx.Query(ctx, teamSelect+` WHERE t.id = $1`, id))
		if err != nil {
			return t, err
		}
		return t, audit.Record(ctx, tx, "team.create", "team", id.String(), nil, t)
	})
}

func (h *Handler) updateTeam(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in TeamInput) (Team, error) {
		before, err := database.One[Team](tx.Query(ctx, teamSelect+` WHERE t.id = $1`, id))
		if database.NotFound(err) {
			return before, httpx.NotFound("team")
		}
		if err != nil {
			return before, err
		}
		if in.Name != nil && strings.TrimSpace(*in.Name) == "" {
			return before, httpx.Invalid(map[string]string{"name": "cannot be empty"})
		}
		_, err = tx.Exec(ctx, `UPDATE teams SET name = coalesce($2, name), description = coalesce($3, description), is_active = coalesce($4, is_active) WHERE id = $1`,
			id, trimPtr(in.Name), in.Description, in.IsActive)
		if database.IsUnique(err, "") {
			return before, httpx.Conflict("duplicate", "a team with this name already exists")
		}
		if err != nil {
			return before, err
		}
		after, err := database.One[Team](tx.Query(ctx, teamSelect+` WHERE t.id = $1`, id))
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "team.update", "team", id.String(), before, after)
	})
}

// ---------------------------------------------------------------------------------------------
// Employees
// ---------------------------------------------------------------------------------------------

// Employee is the directory card everyone with team.view sees. Employment details (type, dates,
// leave entitlement) are filled only for team.manage, the employee themselves and their manager.
type Employee struct {
	ID              uuid.UUID  `json:"id" db:"id"`
	UserID          *uuid.UUID `json:"user_id" db:"user_id"`
	EmployeeNumber  *string    `json:"employee_number" db:"employee_number"`
	FullName        string     `json:"full_name" db:"full_name"`
	Email           *string    `json:"email" db:"email"`
	Phone           *string    `json:"phone" db:"phone"`
	JobTitle        *string    `json:"job_title" db:"job_title"`
	TeamID          *uuid.UUID `json:"team_id" db:"team_id"`
	TeamName        *string    `json:"team_name" db:"team_name"`
	ManagerID       *uuid.UUID `json:"manager_id" db:"manager_id"`
	ManagerName     *string    `json:"manager_name" db:"manager_name"`
	ManagerUserID   *uuid.UUID `json:"-" db:"manager_user_id"`
	Status          string     `json:"status" db:"status"`
	Role            *string    `json:"role" db:"role"`
	OnLeaveToday    bool       `json:"on_leave_today" db:"on_leave_today"`
	OpenTasks       int        `json:"open_tasks" db:"open_tasks"`
	EmploymentType  *string    `json:"employment_type" db:"employment_type"`
	StartDate       *web.Date  `json:"start_date" db:"start_date"`
	EndDate         *web.Date  `json:"end_date" db:"end_date"`
	AnnualLeaveDays *float64   `json:"annual_leave_days" db:"annual_leave_days"`
	DetailsVisible  bool       `json:"details_visible" db:"-"`
}

const employeeSelect = `
	SELECT e.id, e.user_id, e.employee_number, e.full_name, coalesce(e.email, u.email) AS email, e.phone, e.job_title,
	       e.team_id, t.name AS team_name, e.manager_id, m.full_name AS manager_name, m.user_id AS manager_user_id, e.status,
	       bm.role, e.employment_type, e.start_date, e.end_date, e.annual_leave_days::float8 AS annual_leave_days,
	       EXISTS (SELECT 1 FROM leave_requests l WHERE l.employee_id = e.id AND l.status = 'approved' AND $1::date BETWEEN l.start_date AND l.end_date) AS on_leave_today,
	       (SELECT count(*) FROM tasks k WHERE e.user_id IS NOT NULL AND k.assignee_user_id = e.user_id AND k.status IN ('todo','in_progress','blocked')) AS open_tasks
	FROM employees e
	LEFT JOIN users u ON u.id = e.user_id
	LEFT JOIN teams t ON t.id = e.team_id
	LEFT JOIN employees m ON m.id = e.manager_id
	LEFT JOIN business_members bm ON bm.business_id = e.business_id AND bm.user_id = e.user_id AND bm.status = 'active'`

func redact(p *authz.Principal, e *Employee) {
	e.DetailsVisible = p.Can(authz.TeamManage) || (e.UserID != nil && *e.UserID == p.UserID) || (e.ManagerUserID != nil && *e.ManagerUserID == p.UserID)
	if !e.DetailsVisible {
		e.EmploymentType, e.StartDate, e.EndDate, e.AnnualLeaveDays = nil, nil, nil, nil
	}
}

func (h *Handler) listEmployees(w http.ResponseWriter, r *http.Request) {
	team, err := web.QUUID(r, "team_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	status, q := web.QString(r, "status"), web.QString(r, "q")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Employee], error) {
		if status == "" {
			status = "current"
		}
		rows, err := database.Collect[Employee](tx.Query(ctx, employeeSelect+`
			WHERE ($2::uuid IS NULL OR e.team_id = $2)
			  AND ($3 = 'all' OR ($3 = 'current' AND e.status <> 'former') OR e.status = $3)
			  AND ($4 = '' OR e.full_name ILIKE '%' || $4 || '%' OR e.job_title ILIKE '%' || $4 || '%' OR e.employee_number ILIKE '%' || $4 || '%')
			ORDER BY e.full_name LIMIT 500`, web.Today(), team, status, q))
		for i := range rows {
			redact(p, &rows[i])
		}
		return httpx.List[Employee]{Data: rows}, err
	})
}

type LeaveBalance struct {
	Year        int      `json:"year"`
	Entitlement *float64 `json:"entitlement"`
	Taken       float64  `json:"taken"`
	Pending     float64  `json:"pending"`
	Remaining   *float64 `json:"remaining"`
	Note        string   `json:"note"`
}

type EmployeeProfile struct {
	Employee
	DirectReports []Employee       `json:"direct_reports"`
	Leave         []LeaveRequest   `json:"leave"`
	Balance       *LeaveBalance    `json:"leave_balance"`
	Checklists    []ChecklistBrief `json:"checklists"`
	Assets        []AssetBrief     `json:"assets"`
	CanManage     bool             `json:"can_manage"`
}

type ChecklistBrief struct {
	ID         uuid.UUID `json:"id" db:"id"`
	Number     string    `json:"number" db:"number"`
	Name       string    `json:"name" db:"name"`
	Category   string    `json:"category" db:"category"`
	Status     string    `json:"status" db:"status"`
	StepsTotal int       `json:"steps_total" db:"steps_total"`
	StepsDone  int       `json:"steps_done" db:"steps_done"`
}

type AssetBrief struct {
	ID     uuid.UUID `json:"id" db:"id"`
	Tag    string    `json:"tag" db:"tag"`
	Name   string    `json:"name" db:"name"`
	Status string    `json:"status" db:"status"`
}

func (h *Handler) me(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (EmployeeProfile, error) {
		var id uuid.UUID
		err := tx.QueryRow(ctx, `SELECT id FROM employees WHERE user_id = $1`, p.UserID).Scan(&id)
		if database.NotFound(err) {
			return EmployeeProfile{}, httpx.NotFound("employee record for you")
		}
		if err != nil {
			return EmployeeProfile{}, err
		}
		return loadProfile(ctx, tx, p, id)
	})
}

func (h *Handler) getEmployee(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (EmployeeProfile, error) {
		return loadProfile(ctx, tx, p, id)
	})
}

func loadProfile(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID) (EmployeeProfile, error) {
	e, err := database.One[Employee](tx.Query(ctx, employeeSelect+` WHERE e.id = $2`, web.Today(), id))
	if database.NotFound(err) {
		return EmployeeProfile{}, httpx.NotFound("employee")
	}
	if err != nil {
		return EmployeeProfile{}, err
	}
	self := e.UserID != nil && *e.UserID == p.UserID
	if !self && !p.Can(authz.TeamView) {
		return EmployeeProfile{}, httpx.NotFound("employee")
	}
	redact(p, &e)
	prof := EmployeeProfile{Employee: e, CanManage: p.Can(authz.TeamManage), Leave: []LeaveRequest{}, Checklists: []ChecklistBrief{}, Assets: []AssetBrief{}}
	if prof.DirectReports, err = database.Collect[Employee](tx.Query(ctx, employeeSelect+` WHERE e.manager_id = $2 AND e.status <> 'former' ORDER BY e.full_name`, web.Today(), id)); err != nil {
		return prof, err
	}
	for i := range prof.DirectReports {
		redact(p, &prof.DirectReports[i])
	}
	if e.DetailsVisible || p.Can(authz.LeaveApprove) {
		if prof.Leave, err = database.Collect[LeaveRequest](tx.Query(ctx, leaveSelect+` WHERE l.employee_id = $1 ORDER BY l.start_date DESC LIMIT 50`, id)); err != nil {
			return prof, err
		}
		b, err := balance(ctx, tx, id, web.Today().Year())
		if err != nil {
			return prof, err
		}
		prof.Balance = &b
	}
	if e.DetailsVisible || p.Can(authz.WorkflowsManage) {
		if prof.Checklists, err = database.Collect[ChecklistBrief](tx.Query(ctx, `
			SELECT r.id, r.number, r.name, r.category, r.status,
			       (SELECT count(*) FROM workflow_run_steps s WHERE s.run_id = r.id) AS steps_total,
			       (SELECT count(*) FROM workflow_run_steps s WHERE s.run_id = r.id AND s.status <> 'pending') AS steps_done
			FROM workflow_runs r WHERE r.subject_type = 'employee' AND r.subject_id = $1 ORDER BY r.started_at DESC`, id)); err != nil {
			return prof, err
		}
	}
	if e.DetailsVisible || p.Can(authz.AssetsView) {
		if prof.Assets, err = database.Collect[AssetBrief](tx.Query(ctx, `SELECT id, tag, name, status FROM asset_register WHERE custodian_id = $1 AND status NOT IN ('disposed','written_off') ORDER BY tag`, id)); err != nil {
			return prof, err
		}
	}
	return prof, nil
}

type EmployeeInput struct {
	UserID          *uuid.UUID `json:"user_id"`
	EmployeeNumber  *string    `json:"employee_number"`
	FullName        *string    `json:"full_name"`
	Email           *string    `json:"email"`
	Phone           *string    `json:"phone"`
	JobTitle        *string    `json:"job_title"`
	TeamID          *uuid.UUID `json:"team_id"`
	ManagerID       *uuid.UUID `json:"manager_id"`
	EmploymentType  *string    `json:"employment_type"`
	Status          *string    `json:"status"`
	StartDate       *web.Date  `json:"start_date"`
	EndDate         *web.Date  `json:"end_date"`
	AnnualLeaveDays *float64   `json:"annual_leave_days"`
	// OnboardingTemplateID starts an onboarding checklist for the new employee.
	OnboardingTemplateID *uuid.UUID `json:"onboarding_template_id"`
	ClearManager         bool       `json:"clear_manager"`
	ClearTeam            bool       `json:"clear_team"`
}

func (in EmployeeInput) check(ctx context.Context, tx pgx.Tx, create bool, self *uuid.UUID) error {
	v := validate.V{}
	if create && (in.FullName == nil || strings.TrimSpace(*in.FullName) == "") {
		v.Add("full_name", "is required")
	}
	if !create && in.FullName != nil && strings.TrimSpace(*in.FullName) == "" {
		v.Add("full_name", "cannot be empty")
	}
	if in.EmploymentType != nil {
		v.OneOf("employment_type", *in.EmploymentType, "full_time", "part_time", "contract", "temporary", "intern")
	}
	if in.Status != nil {
		v.OneOf("status", *in.Status, "onboarding", "active", "offboarding", "former")
	}
	if in.AnnualLeaveDays != nil && (*in.AnnualLeaveDays < 0 || *in.AnnualLeaveDays > 365) {
		v.Add("annual_leave_days", "must be 0 to 365")
	}
	if in.StartDate != nil && in.EndDate != nil && !in.StartDate.IsZero() && !in.EndDate.IsZero() && in.EndDate.Before(in.StartDate.Time) {
		v.Add("end_date", "cannot be before the start date")
	}
	if in.ManagerID != nil && self != nil && *in.ManagerID == *self {
		v.Add("manager_id", "an employee cannot manage themselves")
	}
	if in.UserID != nil {
		if ok, err := notify.IsMember(ctx, tx, *in.UserID); err != nil {
			return err
		} else if !ok {
			v.Add("user_id", "is not an active member of this business")
		}
	}
	if in.ManagerID != nil && self != nil {
		// Walking up from the proposed manager must not reach this employee.
		var loop bool
		if err := tx.QueryRow(ctx, `WITH RECURSIVE up AS (SELECT id, manager_id FROM employees WHERE id = $1
			UNION SELECT e.id, e.manager_id FROM employees e JOIN up ON e.id = up.manager_id) SELECT EXISTS (SELECT 1 FROM up WHERE id = $2)`,
			*in.ManagerID, *self).Scan(&loop); err != nil {
			return err
		}
		if loop {
			v.Add("manager_id", "would make a reporting loop")
		}
	}
	if f := v.Result(); f != nil {
		return httpx.Invalid(f)
	}
	return nil
}

func fkError(err error) error {
	pe, ok := database.PgError(err)
	if !ok {
		return err
	}
	c := pe.ConstraintName
	switch {
	case pe.Code == "23505" && strings.Contains(c, "user_id"):
		return httpx.Invalid(map[string]string{"user_id": "already has an employee record"})
	case pe.Code == "23505" && strings.Contains(c, "employee_number"):
		return httpx.Invalid(map[string]string{"employee_number": "is already used"})
	case pe.Code == "23503" && strings.Contains(c, "team"):
		return httpx.Invalid(map[string]string{"team_id": "is not a team of this business"})
	case pe.Code == "23503" && strings.Contains(c, "manager"):
		return httpx.Invalid(map[string]string{"manager_id": "is not an employee of this business"})
	}
	return err
}

func (h *Handler) createEmployee(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in EmployeeInput) (EmployeeProfile, error) {
		if err := in.check(ctx, tx, true, nil); err != nil {
			return EmployeeProfile{}, err
		}
		status := "active"
		if in.Status != nil {
			status = *in.Status
		} else if in.OnboardingTemplateID != nil {
			status = "onboarding"
		}
		etype := "full_time"
		if in.EmploymentType != nil {
			etype = *in.EmploymentType
		}
		var id uuid.UUID
		err := tx.QueryRow(ctx, `INSERT INTO employees (business_id, user_id, employee_number, full_name, email, phone, job_title, team_id, manager_id,
			employment_type, status, start_date, end_date, annual_leave_days)
			VALUES ($1,$2,nullif($3,''),$4,nullif($5,''),nullif($6,''),nullif($7,''),$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
			p.BusinessID, in.UserID, deref(in.EmployeeNumber), strings.TrimSpace(*in.FullName), deref(in.Email), deref(in.Phone), deref(in.JobTitle),
			in.TeamID, in.ManagerID, etype, status, in.StartDate, in.EndDate, in.AnnualLeaveDays).Scan(&id)
		if err != nil {
			return EmployeeProfile{}, fkError(err)
		}
		if in.OnboardingTemplateID != nil {
			subject := "employee"
			start := in.StartDate
			if _, err := workflows.Start(ctx, tx, p, workflows.StartInput{TemplateID: *in.OnboardingTemplateID, Name: web.Ptr("Onboarding: " + strings.TrimSpace(*in.FullName)),
				SubjectType: &subject, SubjectID: &id, StartDate: start}); err != nil {
				return EmployeeProfile{}, err
			}
		}
		prof, err := loadProfile(ctx, tx, p, id)
		if err != nil {
			return prof, err
		}
		return prof, audit.Record(ctx, tx, "employee.create", "employee", id.String(), nil, prof.Employee)
	})
}

func (h *Handler) updateEmployee(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in EmployeeInput) (EmployeeProfile, error) {
		before, err := loadProfile(ctx, tx, p, id)
		if err != nil {
			return before, err
		}
		if err := in.check(ctx, tx, false, &id); err != nil {
			return before, err
		}
		_, err = tx.Exec(ctx, `UPDATE employees SET
			user_id = coalesce($2, user_id), employee_number = coalesce(nullif($3,''), employee_number), full_name = coalesce($4, full_name),
			email = coalesce($5, email), phone = coalesce($6, phone), job_title = coalesce($7, job_title),
			team_id = CASE WHEN $15 THEN NULL ELSE coalesce($8, team_id) END,
			manager_id = CASE WHEN $16 THEN NULL ELSE coalesce($9, manager_id) END,
			employment_type = coalesce($10, employment_type), status = coalesce($11, status), start_date = coalesce($12, start_date),
			end_date = coalesce($13, end_date), annual_leave_days = coalesce($14, annual_leave_days) WHERE id = $1`,
			id, in.UserID, deref(in.EmployeeNumber), trimPtr(in.FullName), in.Email, in.Phone, in.JobTitle, in.TeamID, in.ManagerID,
			in.EmploymentType, in.Status, in.StartDate, in.EndDate, in.AnnualLeaveDays, in.ClearTeam, in.ClearManager)
		if err != nil {
			return before, fkError(err)
		}
		after, err := loadProfile(ctx, tx, p, id)
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "employee.update", "employee", id.String(), before.Employee, after.Employee)
	})
}

// ---------------------------------------------------------------------------------------------
// Leave
// ---------------------------------------------------------------------------------------------

type LeaveRequest struct {
	ID            uuid.UUID  `json:"id" db:"id"`
	EmployeeID    uuid.UUID  `json:"employee_id" db:"employee_id"`
	EmployeeName  string     `json:"employee_name" db:"employee_name"`
	TeamName      *string    `json:"team_name" db:"team_name"`
	LeaveType     string     `json:"leave_type" db:"leave_type"`
	StartDate     web.Date   `json:"start_date" db:"start_date"`
	EndDate       web.Date   `json:"end_date" db:"end_date"`
	Days          float64    `json:"days" db:"days"`
	Reason        *string    `json:"reason" db:"reason"`
	Status        string     `json:"status" db:"status"`
	RequestedBy   uuid.UUID  `json:"requested_by" db:"requested_by"`
	DecidedByName *string    `json:"decided_by_name" db:"decided_by_name"`
	DecidedAt     *time.Time `json:"decided_at" db:"decided_at"`
	DecisionNote  *string    `json:"decision_note" db:"decision_note"`
	CreatedAt     time.Time  `json:"created_at" db:"created_at"`
	EmployeeUser  *uuid.UUID `json:"-" db:"employee_user_id"`
}

const leaveSelect = `
	SELECT l.id, l.employee_id, e.full_name AS employee_name, t.name AS team_name, l.leave_type, l.start_date, l.end_date, l.days::float8 AS days,
	       l.reason, l.status, l.requested_by, d.full_name AS decided_by_name, l.decided_at, l.decision_note, l.created_at, e.user_id AS employee_user_id
	FROM leave_requests l JOIN employees e ON e.id = l.employee_id LEFT JOIN teams t ON t.id = e.team_id LEFT JOIN users d ON d.id = l.decided_by`

func (h *Handler) listLeave(w http.ResponseWriter, r *http.Request) {
	status := web.QString(r, "status")
	emp, err := web.QUUID(r, "employee_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[LeaveRequest], error) {
		all := p.Can(authz.LeaveApprove) || p.Can(authz.TeamManage)
		rows, err := database.Collect[LeaveRequest](tx.Query(ctx, leaveSelect+`
			WHERE ($1 OR e.user_id = $2 OR e.manager_id IN (SELECT id FROM employees WHERE user_id = $2))
			  AND ($3 = '' OR l.status = $3) AND ($4::uuid IS NULL OR l.employee_id = $4)
			ORDER BY (l.status = 'pending') DESC, l.start_date DESC LIMIT 300`, all, p.UserID, status, emp))
		return httpx.List[LeaveRequest]{Data: rows}, err
	})
}

// Weekdays counts Monday to Friday between two dates inclusive. Public holidays are not known
// to the system and are not deducted.
func Weekdays(from, to time.Time) float64 {
	n := 0.0
	for d := from; !d.After(to); d = d.AddDate(0, 0, 1) {
		if wd := d.Weekday(); wd != time.Saturday && wd != time.Sunday {
			n++
		}
	}
	return n
}

func balance(ctx context.Context, tx pgx.Tx, employee uuid.UUID, year int) (LeaveBalance, error) {
	b := LeaveBalance{Year: year, Note: "Annual leave only. Entitlement is the yearly figure on the employee record; carry-over and accrual are not calculated."}
	err := tx.QueryRow(ctx, `SELECT e.annual_leave_days::float8,
		coalesce(sum(l.days) FILTER (WHERE l.status = 'approved'), 0)::float8,
		coalesce(sum(l.days) FILTER (WHERE l.status = 'pending'), 0)::float8
		FROM employees e LEFT JOIN leave_requests l ON l.employee_id = e.id AND l.leave_type = 'annual' AND extract(year FROM l.start_date) = $2
		WHERE e.id = $1 GROUP BY e.annual_leave_days`, employee, year).Scan(&b.Entitlement, &b.Taken, &b.Pending)
	if b.Entitlement != nil {
		rem := *b.Entitlement - b.Taken
		b.Remaining = &rem
	}
	return b, err
}

type LeaveInput struct {
	EmployeeID *uuid.UUID `json:"employee_id"`
	LeaveType  string     `json:"leave_type"`
	StartDate  web.Date   `json:"start_date"`
	EndDate    web.Date   `json:"end_date"`
	Days       *float64   `json:"days"`
	Reason     *string    `json:"reason"`
}

func (h *Handler) requestLeave(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in LeaveInput) (LeaveRequest, error) {
		v := validate.V{}
		v.OneOf("leave_type", in.LeaveType, "annual", "sick", "family_responsibility", "maternity", "parental", "study", "unpaid", "other")
		if in.StartDate.IsZero() {
			v.Add("start_date", "is required")
		}
		if in.EndDate.IsZero() {
			v.Add("end_date", "is required")
		}
		if !in.StartDate.IsZero() && !in.EndDate.IsZero() && in.EndDate.Before(in.StartDate.Time) {
			v.Add("end_date", "cannot be before the start date")
		}
		if f := v.Result(); f != nil {
			return LeaveRequest{}, httpx.Invalid(f)
		}
		var emp uuid.UUID
		if in.EmployeeID == nil {
			err := tx.QueryRow(ctx, `SELECT id FROM employees WHERE user_id = $1 AND status <> 'former'`, p.UserID).Scan(&emp)
			if database.NotFound(err) {
				return LeaveRequest{}, httpx.Unprocessable("no_employee_record", "you have no employee record in this business; ask a manager to add you to the team directory")
			}
			if err != nil {
				return LeaveRequest{}, err
			}
		} else {
			emp = *in.EmployeeID
			var user *uuid.UUID
			err := tx.QueryRow(ctx, `SELECT user_id FROM employees WHERE id = $1`, emp).Scan(&user)
			if database.NotFound(err) {
				return LeaveRequest{}, httpx.Invalid(map[string]string{"employee_id": "is not an employee of this business"})
			}
			if err != nil {
				return LeaveRequest{}, err
			}
			if (user == nil || *user != p.UserID) && !p.Can(authz.TeamManage) {
				return LeaveRequest{}, httpx.Forbidden("recording leave for someone else needs the team.manage permission")
			}
		}
		days := Weekdays(in.StartDate.Time, in.EndDate.Time)
		if in.Days != nil {
			if *in.Days <= 0 || *in.Days > days {
				return LeaveRequest{}, httpx.Invalid(map[string]string{"days": "must be more than 0 and at most the weekdays in the range"})
			}
			days = *in.Days
		}
		if days == 0 {
			return LeaveRequest{}, httpx.Invalid(map[string]string{"end_date": "the range has no weekdays"})
		}
		var overlap bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM leave_requests WHERE employee_id = $1 AND status IN ('pending','approved')
			AND start_date <= $3 AND end_date >= $2)`, emp, in.StartDate, in.EndDate).Scan(&overlap); err != nil {
			return LeaveRequest{}, err
		}
		if overlap {
			return LeaveRequest{}, httpx.Conflict("overlap", "this overlaps leave already requested or approved")
		}
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO leave_requests (business_id, employee_id, leave_type, start_date, end_date, days, reason, requested_by)
			VALUES ($1,$2,$3,$4,$5,$6,nullif($7,''),$8) RETURNING id`, p.BusinessID, emp, in.LeaveType, in.StartDate, in.EndDate, days, deref(in.Reason), p.UserID).Scan(&id); err != nil {
			return LeaveRequest{}, err
		}
		l, err := database.One[LeaveRequest](tx.Query(ctx, leaveSelect+` WHERE l.id = $1`, id))
		if err != nil {
			return l, err
		}
		// The employee's manager, or else every leave approver, is asked to decide.
		var managerUser *uuid.UUID
		_ = tx.QueryRow(ctx, `SELECT m.user_id FROM employees e JOIN employees m ON m.id = e.manager_id WHERE e.id = $1`, emp).Scan(&managerUser)
		msg := notify.Msg{Kind: "leave.requested", Title: "Leave request: " + l.EmployeeName, Body: l.StartDate.Format("2 Jan") + " to " + l.EndDate.Format("2 Jan 2006"),
			Link: "/team/leave?status=pending", EntityType: "employee", EntityID: &emp}
		if managerUser != nil && *managerUser != p.UserID {
			err = notify.User(ctx, tx, managerUser, msg)
		} else {
			err = notify.Holders(ctx, tx, authz.LeaveApprove, msg)
		}
		if err != nil {
			return l, err
		}
		return l, audit.Record(ctx, tx, "leave.request", "leave_request", id.String(), nil, l)
	})
}

type DecideInput struct {
	Decision string  `json:"decision"`
	Note     *string `json:"note"`
}

// decideLeave approves or rejects. Approvers are holders of leave.approve and the employee's
// manager. Nobody decides their own leave except the owner, who has no one to ask.
func (h *Handler) decideLeave(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in DecideInput) (LeaveRequest, error) {
		l, err := database.One[LeaveRequest](tx.Query(ctx, leaveSelect+` WHERE l.id = $1 FOR UPDATE OF l`, id))
		if database.NotFound(err) {
			return l, httpx.NotFound("leave request")
		}
		if err != nil {
			return l, err
		}
		var isManager bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM employees e JOIN employees m ON m.id = e.manager_id WHERE e.id = $1 AND m.user_id = $2)`,
			l.EmployeeID, p.UserID).Scan(&isManager); err != nil {
			return l, err
		}
		if !p.Can(authz.LeaveApprove) && !isManager {
			return l, httpx.Forbidden("deciding leave needs the leave.approve permission or being the employee's manager")
		}
		own := (l.EmployeeUser != nil && *l.EmployeeUser == p.UserID) || l.RequestedBy == p.UserID
		if own && p.Role != "owner" {
			return l, httpx.Forbidden("you cannot decide your own leave request")
		}
		if l.Status != "pending" {
			return l, httpx.Conflict("decided", "this request is already %s", l.Status)
		}
		var status string
		switch in.Decision {
		case "approve":
			status = "approved"
		case "reject":
			status = "rejected"
			if in.Note == nil || strings.TrimSpace(*in.Note) == "" {
				return l, httpx.Invalid(map[string]string{"note": "give a reason for rejecting"})
			}
		default:
			return l, httpx.Invalid(map[string]string{"decision": "must be approve or reject"})
		}
		if _, err := tx.Exec(ctx, `UPDATE leave_requests SET status = $2, decided_by = $3, decided_at = now(), decision_note = nullif($4,'') WHERE id = $1`,
			id, status, p.UserID, deref(in.Note)); err != nil {
			return l, err
		}
		after, err := database.One[LeaveRequest](tx.Query(ctx, leaveSelect+` WHERE l.id = $1`, id))
		if err != nil {
			return after, err
		}
		for _, u := range []*uuid.UUID{l.EmployeeUser, &l.RequestedBy} {
			if u == nil {
				continue
			}
			if err := notify.User(ctx, tx, u, notify.Msg{Kind: "leave." + status, Title: "Leave " + status + ": " + l.StartDate.Format("2 Jan") + " to " + l.EndDate.Format("2 Jan"),
				Body: deref(in.Note), Link: "/team/leave", EntityType: "employee", EntityID: &l.EmployeeID}); err != nil {
				return after, err
			}
			if l.EmployeeUser != nil && *u == *l.EmployeeUser && l.RequestedBy == *u {
				break
			}
		}
		return after, audit.Record(ctx, tx, "leave."+in.Decision, "leave_request", id.String(), map[string]any{"status": l.Status}, after)
	})
}

func (h *Handler) cancelLeave(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (LeaveRequest, error) {
		l, err := database.One[LeaveRequest](tx.Query(ctx, leaveSelect+` WHERE l.id = $1 FOR UPDATE OF l`, id))
		if database.NotFound(err) {
			return l, httpx.NotFound("leave request")
		}
		if err != nil {
			return l, err
		}
		own := (l.EmployeeUser != nil && *l.EmployeeUser == p.UserID) || l.RequestedBy == p.UserID
		if !own && !p.Can(authz.TeamManage) {
			return l, httpx.Forbidden("only the employee or a team manager can cancel leave")
		}
		if l.Status != "pending" && l.Status != "approved" {
			return l, httpx.Conflict("closed", "this request is already %s", l.Status)
		}
		if l.Status == "approved" && !l.StartDate.After(web.Today()) && !p.Can(authz.TeamManage) {
			return l, httpx.Conflict("started", "leave that has started can only be cancelled by a team manager")
		}
		// A decision time belongs only to approved or rejected requests (a table constraint).
		if _, err := tx.Exec(ctx, `UPDATE leave_requests SET status = 'cancelled', decided_at = NULL, decided_by = NULL WHERE id = $1`, id); err != nil {
			return l, err
		}
		after, err := database.One[LeaveRequest](tx.Query(ctx, leaveSelect+` WHERE l.id = $1`, id))
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "leave.cancel", "leave_request", id.String(), map[string]any{"status": l.Status}, after)
	})
}

type CalendarEntry struct {
	EmployeeID   uuid.UUID `json:"employee_id" db:"employee_id"`
	EmployeeName string    `json:"employee_name" db:"employee_name"`
	TeamName     *string   `json:"team_name" db:"team_name"`
	LeaveType    *string   `json:"leave_type" db:"leave_type"`
	Status       string    `json:"status" db:"status"`
	StartDate    web.Date  `json:"start_date" db:"start_date"`
	EndDate      web.Date  `json:"end_date" db:"end_date"`
}

// calendar shows who is away in a window. People with team.view see everyone; leave types are
// shown only to approvers and team managers, since a leave type can be personal.
func (h *Handler) calendar(w http.ResponseWriter, r *http.Request) {
	from, err := web.QDate(r, "from", web.Today())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	to, err := web.QDate(r, "to", from.AddDate(0, 0, 30))
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[CalendarEntry], error) {
		if to.Before(from) || to.Sub(from) > 370*24*time.Hour {
			return httpx.List[CalendarEntry]{}, httpx.Invalid(map[string]string{"to": "must be after from and within a year"})
		}
		rows, err := database.Collect[CalendarEntry](tx.Query(ctx, `
			SELECT l.employee_id, e.full_name AS employee_name, t.name AS team_name,
			       CASE WHEN $3 OR e.user_id = $5 THEN l.leave_type END AS leave_type, l.status, l.start_date, l.end_date
			FROM leave_requests l JOIN employees e ON e.id = l.employee_id LEFT JOIN teams t ON t.id = e.team_id
			WHERE l.status IN ('pending','approved') AND l.start_date <= $2 AND l.end_date >= $1
			  AND ($4 OR e.user_id = $5)
			ORDER BY l.start_date, e.full_name`, from, to, p.Can(authz.LeaveApprove) || p.Can(authz.TeamManage), p.Can(authz.TeamView), p.UserID))
		return httpx.List[CalendarEntry]{Data: rows}, err
	})
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return strings.TrimSpace(*s)
}

func trimPtr(s *string) *string {
	if s == nil {
		return nil
	}
	t := strings.TrimSpace(*s)
	return &t
}
