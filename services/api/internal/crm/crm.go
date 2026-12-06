// Package crm owns the relationship side of customers: leads and the sales pipeline, logged
// interactions, contact people and the customer's relationship profile and timeline. The
// customer record itself is shared with finance (package contacts); nothing here posts to the
// ledger, and commercial figures are read from invoices only for callers who may see sales.
package crm

import (
	"context"
	"net/http"
	"regexp"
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
	view, manage := authz.Require(authz.CRMView), authz.Require(authz.CRMManage)
	admin := authz.Require(authz.BusinessManage)
	r.With(view).Get("/pipeline-stages", h.listStages)
	r.With(admin).Post("/pipeline-stages", h.createStage)
	r.With(admin).Patch("/pipeline-stages/{id}", h.updateStage)
	r.With(view).Get("/crm/summary", h.summary)
	r.With(view).Get("/crm/duplicates", h.duplicates)
	r.With(view).Get("/crm/customers", h.listCustomerRelationships)
	r.With(view).Get("/leads", h.listLeads)
	r.With(manage).Post("/leads", h.createLead)
	r.With(view).Get("/leads/{id}", h.getLead)
	r.With(manage).Patch("/leads/{id}", h.updateLead)
	r.With(manage).Post("/leads/{id}/stage", h.moveLead)
	r.With(manage).Post("/leads/{id}/convert", h.convertLead)
	r.With(manage).Post("/leads/{id}/archive", h.archiveLead)
	r.With(view).Get("/leads/{id}/timeline", h.leadTimeline)
	r.With(view).Get("/interactions", h.listInteractions)
	r.With(manage).Post("/interactions", h.createInteraction)
	r.With(view).Get("/customers/{id}/relationship", h.relationship)
	r.With(manage).Patch("/customers/{id}/relationship", h.updateRelationship)
	r.With(view).Get("/customers/{id}/contacts", h.listContacts)
	r.With(manage).Post("/customers/{id}/contacts", h.createContact)
	r.With(manage).Patch("/customer-contacts/{id}", h.updateContact)
	r.With(manage).Delete("/customer-contacts/{id}", h.deleteContact)
	r.With(view).Get("/customers/{id}/timeline", h.customerTimeline)
}

// ---------------------------------------------------------------------------------------------
// Pipeline stages
// ---------------------------------------------------------------------------------------------

type Stage struct {
	ID         uuid.UUID `json:"id" db:"id"`
	Name       string    `json:"name" db:"name"`
	Position   int       `json:"position" db:"position"`
	Outcome    string    `json:"outcome" db:"outcome"`
	IsActive   bool      `json:"is_active" db:"is_active"`
	OpenLeads  int       `json:"lead_count" db:"lead_count"`
	ValueCents int64     `json:"value_cents" db:"value_cents"`
}

const stageSelect = `
	SELECT s.id, s.name, s.position, s.outcome, s.is_active,
	       count(l.id) AS lead_count, coalesce(sum(l.estimated_value_cents), 0) AS value_cents
	FROM pipeline_stages s LEFT JOIN leads l ON l.stage_id = s.id AND l.archived_at IS NULL`

func (h *Handler) listStages(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Stage], error) {
		rows, err := database.Collect[Stage](tx.Query(ctx, stageSelect+` WHERE s.is_active GROUP BY s.id ORDER BY s.position, s.name`))
		return httpx.List[Stage]{Data: rows}, err
	})
}

type StageInput struct {
	Name     *string `json:"name"`
	Position *int    `json:"position"`
	Outcome  *string `json:"outcome"`
	IsActive *bool   `json:"is_active"`
}

func (in StageInput) check(create bool) error {
	v := validate.V{}
	if create && in.Name == nil {
		v.Add("name", "is required")
	}
	if in.Name != nil {
		v.Required("name", strings.TrimSpace(*in.Name))
		v.MaxLen("name", *in.Name, 60)
	}
	if in.Outcome != nil {
		v.OneOf("outcome", *in.Outcome, "open", "won", "lost")
	}
	if f := v.Result(); f != nil {
		return httpx.Invalid(f)
	}
	return nil
}

func (h *Handler) createStage(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in StageInput) (Stage, error) {
		if err := in.check(true); err != nil {
			return Stage{}, err
		}
		outcome := "open"
		if in.Outcome != nil {
			outcome = *in.Outcome
		}
		var id uuid.UUID
		err := tx.QueryRow(ctx, `INSERT INTO pipeline_stages (business_id, name, position, outcome)
			VALUES ($1, $2, coalesce($3, (SELECT coalesce(max(position),0) + 1 FROM pipeline_stages)), $4) RETURNING id`,
			p.BusinessID, strings.TrimSpace(*in.Name), in.Position, outcome).Scan(&id)
		if database.IsUnique(err, "pipeline_stages_name") {
			return Stage{}, httpx.Conflict("duplicate_stage", "a stage with that name already exists")
		}
		if err != nil {
			return Stage{}, err
		}
		s, err := database.One[Stage](tx.Query(ctx, stageSelect+` WHERE s.id = $1 GROUP BY s.id`, id))
		if err != nil {
			return s, err
		}
		return s, audit.Record(ctx, tx, "pipeline_stage.create", "pipeline_stage", id.String(), nil, s)
	})
}

func (h *Handler) updateStage(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in StageInput) (Stage, error) {
		if err := in.check(false); err != nil {
			return Stage{}, err
		}
		before, err := database.One[Stage](tx.Query(ctx, stageSelect+` WHERE s.id = $1 GROUP BY s.id`, id))
		if database.NotFound(err) {
			return before, httpx.NotFound("pipeline stage")
		}
		if err != nil {
			return before, err
		}
		if in.IsActive != nil && !*in.IsActive && before.OpenLeads > 0 {
			return before, httpx.Conflict("stage_in_use", "move the %d leads in %q to another stage first", before.OpenLeads, before.Name)
		}
		if _, err := tx.Exec(ctx, `UPDATE pipeline_stages SET name = coalesce($2, name), position = coalesce($3, position),
			outcome = coalesce($4, outcome), is_active = coalesce($5, is_active) WHERE id = $1`, id, trimPtr(in.Name), in.Position, in.Outcome, in.IsActive); err != nil {
			if database.IsUnique(err, "pipeline_stages_name") {
				return before, httpx.Conflict("duplicate_stage", "a stage with that name already exists")
			}
			return before, err
		}
		after, err := database.One[Stage](tx.Query(ctx, stageSelect+` WHERE s.id = $1 GROUP BY s.id`, id))
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "pipeline_stage.update", "pipeline_stage", id.String(), before, after)
	})
}

// ---------------------------------------------------------------------------------------------
// Leads
// ---------------------------------------------------------------------------------------------

type Lead struct {
	ID                  uuid.UUID  `json:"id" db:"id"`
	Number              string     `json:"number" db:"number"`
	ContactName         string     `json:"contact_name" db:"contact_name"`
	Company             *string    `json:"company" db:"company"`
	Email               *string    `json:"email" db:"email"`
	Phone               *string    `json:"phone" db:"phone"`
	Source              *string    `json:"source" db:"source"`
	Interest            *string    `json:"interest" db:"interest"`
	EstimatedValueCents *int64     `json:"estimated_value_cents" db:"estimated_value_cents"`
	StageID             uuid.UUID  `json:"stage_id" db:"stage_id"`
	StageName           string     `json:"stage_name" db:"stage_name"`
	Outcome             string     `json:"outcome" db:"outcome"`
	OwnerUserID         *uuid.UUID `json:"owner_user_id" db:"owner_user_id"`
	OwnerName           *string    `json:"owner_name" db:"owner_name"`
	NextAction          *string    `json:"next_action" db:"next_action"`
	NextActionDate      *web.Date  `json:"next_action_date" db:"next_action_date"`
	Notes               *string    `json:"notes" db:"notes"`
	LostReason          *string    `json:"lost_reason" db:"lost_reason"`
	CustomerID          *uuid.UUID `json:"customer_id" db:"customer_id"`
	CustomerName        *string    `json:"customer_name" db:"customer_name"`
	ConvertedAt         *time.Time `json:"converted_at" db:"converted_at"`
	ClosedAt            *time.Time `json:"closed_at" db:"closed_at"`
	ArchivedAt          *time.Time `json:"archived_at" db:"archived_at"`
	OpenTasks           int        `json:"open_tasks" db:"open_tasks"`
	LastInteractionAt   *time.Time `json:"last_interaction_at" db:"last_interaction_at"`
	CreatedAt           time.Time  `json:"created_at" db:"created_at"`
	UpdatedAt           time.Time  `json:"updated_at" db:"updated_at"`
}

const leadSelect = `
	SELECT l.id, l.number, l.contact_name, l.company, l.email, l.phone, l.source, l.interest, l.estimated_value_cents,
	       l.stage_id, s.name AS stage_name, s.outcome, l.owner_user_id, u.full_name AS owner_name, l.next_action, l.next_action_date,
	       l.notes, l.lost_reason, l.customer_id, c.name AS customer_name, l.converted_at, l.closed_at, l.archived_at, l.created_at, l.updated_at,
	       (SELECT count(*) FROM tasks t WHERE t.lead_id = l.id AND t.status IN ('todo','in_progress','blocked')) AS open_tasks,
	       (SELECT max(i.occurred_at) FROM interactions i WHERE i.lead_id = l.id) AS last_interaction_at
	FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id
	LEFT JOIN users u ON u.id = l.owner_user_id LEFT JOIN customers c ON c.id = l.customer_id`

func getLead(ctx context.Context, tx pgx.Tx, id uuid.UUID) (Lead, error) {
	l, err := database.One[Lead](tx.Query(ctx, leadSelect+` WHERE l.id = $1`, id))
	if database.NotFound(err) {
		return l, httpx.NotFound("lead")
	}
	return l, err
}

// listLeads filters by stage, owner ("me" for the caller), status (open, won, lost, archived,
// all), next action due (overdue, today, week), customer and free text.
func (h *Handler) listLeads(w http.ResponseWriter, r *http.Request) {
	stage, err := web.QUUID(r, "stage_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	customer, err := web.QUUID(r, "customer_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	owner := web.QString(r, "owner")
	status := web.QString(r, "status")
	due := web.QString(r, "due")
	source := web.QString(r, "source")
	q := web.QString(r, "q")
	created := web.QString(r, "created")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Lead], error) {
		var ownerID *uuid.UUID
		switch owner {
		case "", "all":
		case "me":
			ownerID = &p.UserID
		default:
			id, err := uuid.Parse(owner)
			if err != nil {
				return httpx.List[Lead]{}, httpx.BadRequest("invalid_query", "owner must be me, all or a user id")
			}
			ownerID = &id
		}
		if status == "" {
			status = "open"
		}
		rows, err := database.Collect[Lead](tx.Query(ctx, leadSelect+`
			WHERE ($1::uuid IS NULL OR l.stage_id = $1) AND ($2::uuid IS NULL OR l.owner_user_id = $2)
			  AND CASE $3 WHEN 'all' THEN true WHEN 'archived' THEN l.archived_at IS NOT NULL
			              WHEN 'open' THEN l.archived_at IS NULL AND s.outcome = 'open'
			              ELSE l.archived_at IS NULL AND s.outcome = $3 END
			  AND CASE $4 WHEN 'overdue' THEN l.next_action_date < $7 WHEN 'today' THEN l.next_action_date = $7
			              WHEN 'week' THEN l.next_action_date BETWEEN $7 AND $7::date + 7 ELSE true END
			  AND ($5 = '' OR l.source = $5)
			  AND CASE $8 WHEN '7d' THEN l.created_at >= $7::date - 7 WHEN '30d' THEN l.created_at >= $7::date - 30 ELSE true END
			  AND ($6 = '' OR l.contact_name ILIKE '%' || $6 || '%' OR l.company ILIKE '%' || $6 || '%' OR l.email ILIKE '%' || $6 || '%' OR l.number ILIKE '%' || $6 || '%')
			  AND ($9::uuid IS NULL OR l.customer_id = $9)
			ORDER BY s.position, l.next_action_date NULLS LAST, l.created_at DESC LIMIT 500`,
			stage, ownerID, status, due, source, q, web.Today(), created, customer))
		return httpx.List[Lead]{Data: rows}, err
	})
}

func (h *Handler) getLead(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Lead, error) {
		return getLead(ctx, tx, id)
	})
}

type LeadInput struct {
	ContactName         *string    `json:"contact_name"`
	Company             *string    `json:"company"`
	Email               *string    `json:"email"`
	Phone               *string    `json:"phone"`
	Source              *string    `json:"source"`
	Interest            *string    `json:"interest"`
	EstimatedValueCents *int64     `json:"estimated_value_cents"`
	StageID             *uuid.UUID `json:"stage_id"`
	OwnerUserID         *uuid.UUID `json:"owner_user_id"`
	NextAction          *string    `json:"next_action"`
	NextActionDate      *web.Date  `json:"next_action_date"`
	Notes               *string    `json:"notes"`
}

func (in LeadInput) check(create bool) error {
	v := validate.V{}
	if create && in.ContactName == nil {
		v.Add("contact_name", "is required")
	}
	if in.ContactName != nil {
		v.Required("contact_name", strings.TrimSpace(*in.ContactName))
		v.MaxLen("contact_name", *in.ContactName, 200)
	}
	if in.Email != nil && strings.TrimSpace(*in.Email) != "" {
		v.Email("email", strings.TrimSpace(*in.Email))
	}
	if in.EstimatedValueCents != nil {
		v.NonNegative("estimated_value_cents", *in.EstimatedValueCents)
	}
	if create && in.Email == nil && in.Phone == nil {
		v.Add("email", "give an email address or a phone number so the lead can be contacted")
	}
	if f := v.Result(); f != nil {
		return httpx.Invalid(f)
	}
	return nil
}

func checkMember(ctx context.Context, tx pgx.Tx, field string, id *uuid.UUID) error {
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

func (h *Handler) createLead(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in LeadInput) (Lead, error) {
		if err := in.check(true); err != nil {
			return Lead{}, err
		}
		if in.OwnerUserID == nil {
			in.OwnerUserID = &p.UserID
		}
		if err := checkMember(ctx, tx, "owner_user_id", in.OwnerUserID); err != nil {
			return Lead{}, err
		}
		if in.StageID == nil {
			var first uuid.UUID
			if err := tx.QueryRow(ctx, `SELECT id FROM pipeline_stages WHERE is_active AND outcome = 'open' ORDER BY position LIMIT 1`).Scan(&first); err != nil {
				if database.NotFound(err) {
					return Lead{}, httpx.Unprocessable("no_open_stage", "add an open pipeline stage in settings first")
				}
				return Lead{}, err
			}
			in.StageID = &first
		}
		number, _, err := numbering.Next(ctx, tx, p.BusinessID, "LEAD")
		if err != nil {
			return Lead{}, err
		}
		var id uuid.UUID
		err = tx.QueryRow(ctx, `INSERT INTO leads (business_id, number, contact_name, company, email, phone, source, interest, estimated_value_cents,
			stage_id, owner_user_id, next_action, next_action_date, notes, created_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
			p.BusinessID, number, strings.TrimSpace(*in.ContactName), trimPtr(in.Company), trimPtr(in.Email), trimPtr(in.Phone), trimPtr(in.Source),
			trimPtr(in.Interest), in.EstimatedValueCents, in.StageID, in.OwnerUserID, trimPtr(in.NextAction), in.NextActionDate, in.Notes, p.UserID).Scan(&id)
		if err != nil {
			return Lead{}, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO lead_stage_history (business_id, lead_id, to_stage_id, changed_by) VALUES ($1,$2,$3,$4)`,
			p.BusinessID, id, in.StageID, p.UserID); err != nil {
			return Lead{}, err
		}
		l, err := getLead(ctx, tx, id)
		if err != nil {
			return l, err
		}
		if err := notify.User(ctx, tx, l.OwnerUserID, notify.Msg{Kind: "lead.assigned", Title: "New lead assigned to you: " + leadTitle(l),
			Link: "/crm/leads/" + id.String(), EntityType: "lead", EntityID: &id}); err != nil {
			return l, err
		}
		return l, audit.Record(ctx, tx, "lead.create", "lead", id.String(), nil, l)
	})
}

func leadTitle(l Lead) string {
	if l.Company != nil && *l.Company != "" {
		return l.ContactName + " (" + *l.Company + ")"
	}
	return l.ContactName
}

func (h *Handler) updateLead(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in LeadInput) (Lead, error) {
		if err := in.check(false); err != nil {
			return Lead{}, err
		}
		if in.StageID != nil {
			return Lead{}, httpx.BadRequest("use_stage_endpoint", "move a lead between stages with POST /leads/{id}/stage")
		}
		before, err := getLead(ctx, tx, id)
		if err != nil {
			return before, err
		}
		if before.ConvertedAt != nil || before.ArchivedAt != nil {
			return before, httpx.Conflict("lead_closed", "converted and archived leads are kept as history and cannot be edited")
		}
		if err := checkMember(ctx, tx, "owner_user_id", in.OwnerUserID); err != nil {
			return before, err
		}
		if _, err := tx.Exec(ctx, `UPDATE leads SET contact_name = coalesce($2, contact_name), company = coalesce($3, company),
			email = coalesce($4, email), phone = coalesce($5, phone), source = coalesce($6, source), interest = coalesce($7, interest),
			estimated_value_cents = coalesce($8, estimated_value_cents), owner_user_id = coalesce($9, owner_user_id),
			next_action = coalesce($10, next_action), next_action_date = coalesce($11, next_action_date), notes = coalesce($12, notes)
			WHERE id = $1`, id, trimPtr(in.ContactName), trimPtr(in.Company), trimPtr(in.Email), trimPtr(in.Phone), trimPtr(in.Source),
			trimPtr(in.Interest), in.EstimatedValueCents, in.OwnerUserID, trimPtr(in.NextAction), in.NextActionDate, in.Notes); err != nil {
			return before, err
		}
		after, err := getLead(ctx, tx, id)
		if err != nil {
			return after, err
		}
		if in.OwnerUserID != nil && (before.OwnerUserID == nil || *before.OwnerUserID != *in.OwnerUserID) {
			if err := notify.User(ctx, tx, in.OwnerUserID, notify.Msg{Kind: "lead.assigned", Title: "Lead assigned to you: " + leadTitle(after),
				Link: "/crm/leads/" + id.String(), EntityType: "lead", EntityID: &id}); err != nil {
				return after, err
			}
		}
		return after, audit.Record(ctx, tx, "lead.update", "lead", id.String(), before, after)
	})
}

type StageMove struct {
	StageID    uuid.UUID `json:"stage_id"`
	LostReason *string   `json:"lost_reason"`
}

// moveLead changes the lead's stage and records the move. Moving to a lost stage needs a reason;
// a lead reaches a won stage by conversion, so the customer record exists.
func (h *Handler) moveLead(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in StageMove) (Lead, error) {
		before, err := getLead(ctx, tx, id)
		if err != nil {
			return before, err
		}
		if before.ConvertedAt != nil || before.ArchivedAt != nil {
			return before, httpx.Conflict("lead_closed", "converted and archived leads cannot change stage")
		}
		var outcome string
		var active bool
		if err := tx.QueryRow(ctx, `SELECT outcome, is_active FROM pipeline_stages WHERE id = $1`, in.StageID).Scan(&outcome, &active); err != nil {
			if database.NotFound(err) {
				return before, httpx.Invalid(map[string]string{"stage_id": "is not a pipeline stage of this business"})
			}
			return before, err
		}
		if !active {
			return before, httpx.Invalid(map[string]string{"stage_id": "is archived"})
		}
		if in.StageID == before.StageID {
			return before, nil
		}
		switch outcome {
		case "won":
			return before, httpx.Unprocessable("convert_to_win", "convert the lead to a customer to mark it won")
		case "lost":
			if in.LostReason == nil || strings.TrimSpace(*in.LostReason) == "" {
				return before, httpx.Invalid(map[string]string{"lost_reason": "say why the lead was lost"})
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE leads SET stage_id = $2,
			lost_reason = CASE WHEN $3 = 'lost' THEN $4 ELSE NULL END,
			closed_at = CASE WHEN $3 = 'lost' THEN now() ELSE NULL END WHERE id = $1`, id, in.StageID, outcome, trimPtr(in.LostReason)); err != nil {
			return before, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO lead_stage_history (business_id, lead_id, from_stage_id, to_stage_id, changed_by) VALUES ($1,$2,$3,$4,$5)`,
			p.BusinessID, id, before.StageID, in.StageID, p.UserID); err != nil {
			return before, err
		}
		after, err := getLead(ctx, tx, id)
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "lead.stage", "lead", id.String(),
			map[string]any{"stage": before.StageName}, map[string]any{"stage": after.StageName, "number": after.Number, "lost_reason": after.LostReason})
	})
}

type ConvertInput struct {
	// CustomerID links the lead to an existing customer instead of creating one.
	CustomerID *uuid.UUID `json:"customer_id"`
	// CustomerName overrides the new customer's name (default: company, else contact name).
	CustomerName *string `json:"customer_name"`
	// IgnoreDuplicates creates a new customer even when likely duplicates exist.
	IgnoreDuplicates bool `json:"ignore_duplicates"`
}

type ConvertResult struct {
	Lead       Lead      `json:"lead"`
	CustomerID uuid.UUID `json:"customer_id"`
	Created    bool      `json:"created"`
}

// convertLead turns a lead into a customer without re-entering anything: the customer gets the
// lead's details and contact person, the lead keeps its history and points at the customer, and
// its open tasks and interactions follow the customer too.
func (h *Handler) convertLead(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ConvertInput) (ConvertResult, error) {
		if _, err := tx.Exec(ctx, `SELECT 1 FROM leads WHERE id = $1 FOR UPDATE`, id); err != nil {
			return ConvertResult{}, err
		}
		l, err := getLead(ctx, tx, id)
		if err != nil {
			return ConvertResult{}, err
		}
		if l.ConvertedAt != nil {
			return ConvertResult{}, httpx.Conflict("already_converted", "this lead was converted on %s", l.ConvertedAt.Format("2 Jan 2006"))
		}
		if l.ArchivedAt != nil {
			return ConvertResult{}, httpx.Conflict("lead_closed", "archived leads cannot be converted")
		}
		var wonStage uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT id FROM pipeline_stages WHERE is_active AND outcome = 'won' ORDER BY position LIMIT 1`).Scan(&wonStage); err != nil {
			if database.NotFound(err) {
				return ConvertResult{}, httpx.Unprocessable("no_won_stage", "add a pipeline stage with the outcome won first")
			}
			return ConvertResult{}, err
		}
		res := ConvertResult{}
		if in.CustomerID != nil {
			if err := tx.QueryRow(ctx, `SELECT id FROM customers WHERE id = $1`, *in.CustomerID).Scan(&res.CustomerID); err != nil {
				if database.NotFound(err) {
					return res, httpx.Invalid(map[string]string{"customer_id": "is not a customer of this business"})
				}
				return res, err
			}
		} else {
			if !in.IgnoreDuplicates {
				d, err := findDuplicates(ctx, tx, l.Email, l.Phone, l.Company)
				if err != nil {
					return res, err
				}
				if len(d.Customers) > 0 {
					names := []string{}
					for _, c := range d.Customers {
						names = append(names, c.Name)
					}
					return res, httpx.Conflict("possible_duplicate", "a customer with the same email, phone or name exists: %s. Link the lead to it, or convert anyway", strings.Join(names, ", "))
				}
			}
			name := l.ContactName
			if l.Company != nil && strings.TrimSpace(*l.Company) != "" {
				name = *l.Company
			}
			if in.CustomerName != nil && strings.TrimSpace(*in.CustomerName) != "" {
				name = strings.TrimSpace(*in.CustomerName)
			}
			if err := tx.QueryRow(ctx, `INSERT INTO customers (business_id, name, email, phone, source, owner_user_id, notes, created_by)
				VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, p.BusinessID, name, l.Email, l.Phone, l.Source, l.OwnerUserID,
				l.Notes, p.UserID).Scan(&res.CustomerID); err != nil {
				return res, err
			}
			res.Created = true
			if err := audit.Record(ctx, tx, "customer.create", "customer", res.CustomerID.String(), nil, map[string]any{"name": name, "from_lead": l.Number}); err != nil {
				return res, err
			}
		}
		// The lead's contact person joins the customer, unless that person is already listed.
		if _, err := tx.Exec(ctx, `INSERT INTO customer_contacts (business_id, customer_id, name, email, phone, is_primary)
			SELECT $1, $2, $3, $4, $5, NOT EXISTS (SELECT 1 FROM customer_contacts WHERE customer_id = $2 AND is_primary)
			WHERE NOT EXISTS (SELECT 1 FROM customer_contacts WHERE customer_id = $2 AND lower(name) = lower($3))`,
			p.BusinessID, res.CustomerID, l.ContactName, l.Email, l.Phone); err != nil {
			return res, err
		}
		if _, err := tx.Exec(ctx, `UPDATE leads SET customer_id = $2, converted_at = now(), converted_by = $3, closed_at = now(), stage_id = $4 WHERE id = $1`,
			id, res.CustomerID, p.UserID, wonStage); err != nil {
			return res, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO lead_stage_history (business_id, lead_id, from_stage_id, to_stage_id, changed_by) VALUES ($1,$2,$3,$4,$5)`,
			p.BusinessID, id, l.StageID, wonStage, p.UserID); err != nil {
			return res, err
		}
		if _, err := tx.Exec(ctx, `UPDATE tasks SET customer_id = $2 WHERE lead_id = $1 AND customer_id IS NULL`, id, res.CustomerID); err != nil {
			return res, err
		}
		if _, err := tx.Exec(ctx, `UPDATE interactions SET customer_id = $2 WHERE lead_id = $1 AND customer_id IS NULL`, id, res.CustomerID); err != nil {
			return res, err
		}
		res.Lead, err = getLead(ctx, tx, id)
		if err != nil {
			return res, err
		}
		return res, audit.Record(ctx, tx, "lead.convert", "lead", id.String(), map[string]any{"stage": l.StageName},
			map[string]any{"number": l.Number, "customer_id": res.CustomerID, "customer_created": res.Created})
	})
}

type ArchiveInput struct {
	Reason *string `json:"reason"`
}

func (h *Handler) archiveLead(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ArchiveInput) (Lead, error) {
		before, err := getLead(ctx, tx, id)
		if err != nil {
			return before, err
		}
		if before.ArchivedAt != nil {
			return before, nil
		}
		if _, err := tx.Exec(ctx, `UPDATE leads SET archived_at = now(), notes = CASE WHEN $2::text IS NULL THEN notes ELSE concat_ws(E'\n', notes, 'Archived: ' || $2) END WHERE id = $1`,
			id, trimPtr(in.Reason)); err != nil {
			return before, err
		}
		after, err := getLead(ctx, tx, id)
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "lead.archive", "lead", id.String(), before, after)
	})
}

// ---------------------------------------------------------------------------------------------
// Duplicates
// ---------------------------------------------------------------------------------------------

type Match struct {
	ID     uuid.UUID `json:"id" db:"id"`
	Kind   string    `json:"kind" db:"kind"`
	Name   string    `json:"name" db:"name"`
	Email  *string   `json:"email" db:"email"`
	Phone  *string   `json:"phone" db:"phone"`
	Reason string    `json:"reason" db:"reason"`
}

type Duplicates struct {
	Customers []Match `json:"customers"`
	Leads     []Match `json:"leads"`
}

var nonDigit = regexp.MustCompile(`[^0-9]`)

// normalPhone keeps the last nine digits, so 082 555 0101 and +27 82 555 0101 match.
func normalPhone(s *string) string {
	if s == nil {
		return ""
	}
	d := nonDigit.ReplaceAllString(*s, "")
	if len(d) > 9 {
		d = d[len(d)-9:]
	}
	if len(d) < 7 {
		return ""
	}
	return d
}

func lowerTrim(s *string) string {
	if s == nil {
		return ""
	}
	return strings.ToLower(strings.TrimSpace(*s))
}

// findDuplicates matches on normalised email, phone (last nine digits) and exact name.
func findDuplicates(ctx context.Context, tx pgx.Tx, email, phone, name *string) (Duplicates, error) {
	e, ph, n := lowerTrim(email), normalPhone(phone), lowerTrim(name)
	out := Duplicates{}
	var err error
	out.Customers, err = database.Collect[Match](tx.Query(ctx, `
		SELECT id, 'customer' AS kind, name, email, phone,
		       CASE WHEN $1 <> '' AND lower(trim(email)) = $1 THEN 'same email'
		            WHEN $2 <> '' AND right(regexp_replace(phone, '[^0-9]', '', 'g'), 9) = $2 THEN 'same phone'
		            ELSE 'same name' END AS reason
		FROM customers
		WHERE ($1 <> '' AND lower(trim(email)) = $1)
		   OR ($2 <> '' AND right(regexp_replace(phone, '[^0-9]', '', 'g'), 9) = $2)
		   OR ($3 <> '' AND lower(trim(name)) = $3)
		ORDER BY name LIMIT 10`, e, ph, n))
	if err != nil {
		return out, err
	}
	out.Leads, err = database.Collect[Match](tx.Query(ctx, `
		SELECT id, 'lead' AS kind, contact_name || coalesce(' (' || company || ')', '') AS name, email, phone,
		       CASE WHEN $1 <> '' AND lower(trim(email)) = $1 THEN 'same email'
		            WHEN $2 <> '' AND right(regexp_replace(phone, '[^0-9]', '', 'g'), 9) = $2 THEN 'same phone'
		            ELSE 'same company' END AS reason
		FROM leads
		WHERE archived_at IS NULL AND converted_at IS NULL AND (
		      ($1 <> '' AND lower(trim(email)) = $1)
		   OR ($2 <> '' AND right(regexp_replace(phone, '[^0-9]', '', 'g'), 9) = $2)
		   OR ($3 <> '' AND lower(trim(company)) = $3))
		ORDER BY created_at DESC LIMIT 10`, e, ph, n))
	return out, err
}

func (h *Handler) duplicates(w http.ResponseWriter, r *http.Request) {
	email, phone, name := web.QString(r, "email"), web.QString(r, "phone"), web.QString(r, "name")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Duplicates, error) {
		return findDuplicates(ctx, tx, &email, &phone, &name)
	})
}

// ---------------------------------------------------------------------------------------------
// Interactions
// ---------------------------------------------------------------------------------------------

type Interaction struct {
	ID            uuid.UUID  `json:"id" db:"id"`
	Kind          string     `json:"kind" db:"kind"`
	Subject       string     `json:"subject" db:"subject"`
	Body          *string    `json:"body" db:"body"`
	OccurredAt    time.Time  `json:"occurred_at" db:"occurred_at"`
	LeadID        *uuid.UUID `json:"lead_id" db:"lead_id"`
	CustomerID    *uuid.UUID `json:"customer_id" db:"customer_id"`
	CreatedBy     uuid.UUID  `json:"created_by" db:"created_by"`
	CreatedByName string     `json:"created_by_name" db:"created_by_name"`
	CreatedAt     time.Time  `json:"created_at" db:"created_at"`
}

const interactionSelect = `SELECT i.id, i.kind, i.subject, i.body, i.occurred_at, i.lead_id, i.customer_id, i.created_by,
	u.full_name AS created_by_name, i.created_at FROM interactions i JOIN users u ON u.id = i.created_by`

func (h *Handler) listInteractions(w http.ResponseWriter, r *http.Request) {
	lead, err := web.QUUID(r, "lead_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	customer, err := web.QUUID(r, "customer_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Interaction], error) {
		rows, err := database.Collect[Interaction](tx.Query(ctx, interactionSelect+`
			WHERE ($1::uuid IS NULL OR i.lead_id = $1) AND ($2::uuid IS NULL OR i.customer_id = $2)
			ORDER BY i.occurred_at DESC LIMIT 200`, lead, customer))
		return httpx.List[Interaction]{Data: rows}, err
	})
}

type InteractionInput struct {
	Kind       string     `json:"kind"`
	Subject    string     `json:"subject"`
	Body       *string    `json:"body"`
	OccurredAt *time.Time `json:"occurred_at"`
	LeadID     *uuid.UUID `json:"lead_id"`
	CustomerID *uuid.UUID `json:"customer_id"`
	// FollowUp creates a task for the next step in the same request.
	FollowUp *FollowUp `json:"follow_up"`
}

type FollowUp struct {
	Title          string     `json:"title"`
	DueDate        web.Date   `json:"due_date"`
	AssigneeUserID *uuid.UUID `json:"assignee_user_id"`
	Priority       *string    `json:"priority"`
}

type InteractionResult struct {
	Interaction Interaction `json:"interaction"`
	TaskID      *uuid.UUID  `json:"task_id"`
}

func (h *Handler) createInteraction(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in InteractionInput) (InteractionResult, error) {
		v := validate.V{}
		v.OneOf("kind", in.Kind, "call", "meeting", "email", "visit", "message", "note")
		v.Required("subject", strings.TrimSpace(in.Subject))
		v.MaxLen("subject", in.Subject, 200)
		if in.LeadID == nil && in.CustomerID == nil {
			v.Add("lead_id", "log the interaction against a lead or a customer")
		}
		if in.OccurredAt != nil && in.OccurredAt.After(time.Now().Add(5*time.Minute)) {
			v.Add("occurred_at", "cannot be in the future; schedule a follow-up instead")
		}
		if in.FollowUp != nil {
			v.Required("follow_up.title", strings.TrimSpace(in.FollowUp.Title))
			if in.FollowUp.DueDate.IsZero() {
				v.Add("follow_up.due_date", "is required")
			}
			if in.FollowUp.Priority != nil {
				v.OneOf("follow_up.priority", *in.FollowUp.Priority, "low", "normal", "high", "urgent")
			}
		}
		if f := v.Result(); f != nil {
			return InteractionResult{}, httpx.Invalid(f)
		}
		at := time.Now()
		if in.OccurredAt != nil {
			at = *in.OccurredAt
		}
		// A lead that became a customer logs against the customer too, so its history stays whole.
		if in.LeadID != nil && in.CustomerID == nil {
			if err := tx.QueryRow(ctx, `SELECT customer_id FROM leads WHERE id = $1`, *in.LeadID).Scan(&in.CustomerID); err != nil {
				if database.NotFound(err) {
					return InteractionResult{}, httpx.Invalid(map[string]string{"lead_id": "is not a lead of this business"})
				}
				return InteractionResult{}, err
			}
		}
		var id uuid.UUID
		err := tx.QueryRow(ctx, `INSERT INTO interactions (business_id, kind, subject, body, occurred_at, lead_id, customer_id, created_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, p.BusinessID, in.Kind, strings.TrimSpace(in.Subject), in.Body, at,
			in.LeadID, in.CustomerID, p.UserID).Scan(&id)
		if pe, ok := database.PgError(err); ok && pe.Code == "23503" {
			return InteractionResult{}, httpx.Invalid(map[string]string{"customer_id": "is not a customer or lead of this business"})
		}
		if err != nil {
			return InteractionResult{}, err
		}
		res := InteractionResult{}
		res.Interaction, err = database.One[Interaction](tx.Query(ctx, interactionSelect+` WHERE i.id = $1`, id))
		if err != nil {
			return res, err
		}
		if in.FollowUp != nil {
			assignee := in.FollowUp.AssigneeUserID
			if assignee == nil {
				assignee = &p.UserID
			}
			if err := checkMember(ctx, tx, "follow_up.assignee_user_id", assignee); err != nil {
				return res, err
			}
			prio := "normal"
			if in.FollowUp.Priority != nil {
				prio = *in.FollowUp.Priority
			}
			number, _, err := numbering.Next(ctx, tx, p.BusinessID, "TASK")
			if err != nil {
				return res, err
			}
			var tid uuid.UUID
			if err := tx.QueryRow(ctx, `INSERT INTO tasks (business_id, number, title, description, priority, assignee_user_id, due_date, lead_id, customer_id, labels, created_by)
				VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'{follow-up}',$10) RETURNING id`, p.BusinessID, number, strings.TrimSpace(in.FollowUp.Title),
				"Follow-up to: "+strings.TrimSpace(in.Subject), prio, assignee, in.FollowUp.DueDate, in.LeadID, in.CustomerID, p.UserID).Scan(&tid); err != nil {
				return res, err
			}
			res.TaskID = &tid
			if in.LeadID != nil {
				if _, err := tx.Exec(ctx, `UPDATE leads SET next_action = $2, next_action_date = $3 WHERE id = $1 AND converted_at IS NULL`,
					*in.LeadID, strings.TrimSpace(in.FollowUp.Title), in.FollowUp.DueDate); err != nil {
					return res, err
				}
			}
			if err := notify.User(ctx, tx, assignee, notify.Msg{Kind: "task.assigned", Title: "Follow-up assigned to you: " + strings.TrimSpace(in.FollowUp.Title),
				Body: "Due " + in.FollowUp.DueDate.Format("2 Jan 2006"), Link: "/work/tasks/" + tid.String(), EntityType: "task", EntityID: &tid}); err != nil {
				return res, err
			}
			if err := audit.Record(ctx, tx, "task.create", "task", tid.String(), nil, map[string]any{"number": number, "title": in.FollowUp.Title}); err != nil {
				return res, err
			}
		}
		return res, audit.Record(ctx, tx, "interaction.create", "interaction", id.String(), nil, res.Interaction)
	})
}

// ---------------------------------------------------------------------------------------------
// Customer relationship profile
// ---------------------------------------------------------------------------------------------

type Contact struct {
	ID         uuid.UUID `json:"id" db:"id"`
	CustomerID uuid.UUID `json:"customer_id" db:"customer_id"`
	Name       string    `json:"name" db:"name"`
	Role       *string   `json:"role" db:"role"`
	Email      *string   `json:"email" db:"email"`
	Phone      *string   `json:"phone" db:"phone"`
	IsPrimary  bool      `json:"is_primary" db:"is_primary"`
	Notes      *string   `json:"notes" db:"notes"`
}

const contactSelect = `SELECT id, customer_id, name, role, email, phone, is_primary, notes FROM customer_contacts`

// Commercial is the finance view of a customer, present only for callers who may see sales.
type Commercial struct {
	OutstandingCents   int64     `json:"outstanding_cents" db:"outstanding_cents"`
	OverdueCents       int64     `json:"overdue_cents" db:"overdue_cents"`
	InvoicedTotalCents int64     `json:"invoiced_total_cents" db:"invoiced_total_cents"`
	Invoiced12mCents   int64     `json:"invoiced_12m_cents" db:"invoiced_12m_cents"`
	Received12mCents   int64     `json:"received_12m_cents" db:"received_12m_cents"`
	InvoiceCount       int       `json:"invoice_count" db:"invoice_count"`
	LastInvoiceDate    *web.Date `json:"last_invoice_date" db:"last_invoice_date"`
	FirstInvoiceDate   *web.Date `json:"first_invoice_date" db:"first_invoice_date"`
}

type Relationship struct {
	ID                uuid.UUID   `json:"id" db:"id"`
	Name              string      `json:"name" db:"name"`
	Email             *string     `json:"email" db:"email"`
	Phone             *string     `json:"phone" db:"phone"`
	VATNumber         *string     `json:"vat_number" db:"vat_number"`
	BillingAddress    *string     `json:"billing_address" db:"billing_address"`
	DeliveryAddress   *string     `json:"delivery_address" db:"delivery_address"`
	PaymentTermsDays  int         `json:"payment_terms_days" db:"payment_terms_days"`
	Source            *string     `json:"source" db:"source"`
	Tags              []string    `json:"tags" db:"tags"`
	Notes             *string     `json:"notes" db:"notes"`
	IsActive          bool        `json:"is_active" db:"is_active"`
	OwnerUserID       *uuid.UUID  `json:"owner_user_id" db:"owner_user_id"`
	OwnerName         *string     `json:"owner_name" db:"owner_name"`
	CustomerSince     time.Time   `json:"customer_since" db:"created_at"`
	OpenTasks         int         `json:"open_tasks" db:"open_tasks"`
	OverdueTasks      int         `json:"overdue_tasks" db:"overdue_tasks"`
	ActiveProjects    int         `json:"active_projects" db:"active_projects"`
	OpenLeads         int         `json:"open_leads" db:"open_leads"`
	Interactions90d   int         `json:"interactions_90d" db:"interactions_90d"`
	LastInteractionAt *time.Time  `json:"last_interaction_at" db:"last_interaction_at"`
	Contacts          []Contact   `json:"contacts" db:"-"`
	Commercial        *Commercial `json:"commercial" db:"-"`
}

func loadRelationship(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID) (Relationship, error) {
	rel, err := database.One[Relationship](tx.Query(ctx, `
		SELECT c.id, c.name, c.email, c.phone, c.vat_number, c.billing_address, c.delivery_address, c.payment_terms_days, c.source,
		       c.tags, c.notes, c.is_active, c.owner_user_id, u.full_name AS owner_name, c.created_at,
		       (SELECT count(*) FROM tasks t WHERE t.customer_id = c.id AND t.status IN ('todo','in_progress','blocked')) AS open_tasks,
		       (SELECT count(*) FROM tasks t WHERE t.customer_id = c.id AND t.status IN ('todo','in_progress','blocked') AND t.due_date < $2) AS overdue_tasks,
		       (SELECT count(*) FROM projects pr WHERE pr.customer_id = c.id AND pr.status IN ('planned','active','on_hold')) AS active_projects,
		       (SELECT count(*) FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id
		         WHERE l.customer_id = c.id AND l.archived_at IS NULL AND s.outcome = 'open') AS open_leads,
		       (SELECT count(*) FROM interactions i WHERE i.customer_id = c.id AND i.occurred_at > now() - interval '90 days') AS interactions_90d,
		       (SELECT max(i.occurred_at) FROM interactions i WHERE i.customer_id = c.id) AS last_interaction_at
		FROM customers c LEFT JOIN users u ON u.id = c.owner_user_id WHERE c.id = $1`, id, web.Today()))
	if database.NotFound(err) {
		return rel, httpx.NotFound("customer")
	}
	if err != nil {
		return rel, err
	}
	rel.Contacts, err = database.Collect[Contact](tx.Query(ctx, contactSelect+` WHERE customer_id = $1 ORDER BY is_primary DESC, name`, id))
	if err != nil {
		return rel, err
	}
	if p.Can(authz.SalesView) {
		c, err := database.One[Commercial](tx.Query(ctx, `
			SELECT coalesce(sum(total_cents - amount_paid_cents) FILTER (WHERE status IN ('issued','partially_paid')), 0) AS outstanding_cents,
			       coalesce(sum(total_cents - amount_paid_cents) FILTER (WHERE status IN ('issued','partially_paid') AND due_date < $2), 0) AS overdue_cents,
			       coalesce(sum(total_cents) FILTER (WHERE status NOT IN ('draft','void')), 0) AS invoiced_total_cents,
			       coalesce(sum(total_cents) FILTER (WHERE status NOT IN ('draft','void') AND issue_date > $2::date - 365), 0) AS invoiced_12m_cents,
			       (SELECT coalesce(sum(amount_cents), 0) FROM payments WHERE customer_id = $1 AND status = 'posted' AND payment_date > $2::date - 365) AS received_12m_cents,
			       count(*) FILTER (WHERE status NOT IN ('draft','void')) AS invoice_count,
			       max(issue_date) FILTER (WHERE status NOT IN ('draft','void')) AS last_invoice_date,
			       min(issue_date) FILTER (WHERE status NOT IN ('draft','void')) AS first_invoice_date
			FROM invoices WHERE customer_id = $1`, id, web.Today()))
		if err != nil {
			return rel, err
		}
		rel.Commercial = &c
	}
	if rel.Tags == nil {
		rel.Tags = []string{}
	}
	return rel, nil
}

func (h *Handler) relationship(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Relationship, error) {
		return loadRelationship(ctx, tx, p, id)
	})
}

type RelationshipInput struct {
	Name            *string    `json:"name"`
	Email           *string    `json:"email"`
	Phone           *string    `json:"phone"`
	DeliveryAddress *string    `json:"delivery_address"`
	Source          *string    `json:"source"`
	Tags            []string   `json:"tags"`
	Notes           *string    `json:"notes"`
	OwnerUserID     *uuid.UUID `json:"owner_user_id"`
}

// updateRelationship edits what the business side owns. Billing details, terms and credit limits
// belong to finance and change through PATCH /customers/{id}.
func (h *Handler) updateRelationship(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in RelationshipInput) (Relationship, error) {
		v := validate.V{}
		if in.Name != nil {
			v.Required("name", strings.TrimSpace(*in.Name))
		}
		if in.Email != nil && strings.TrimSpace(*in.Email) != "" {
			v.Email("email", strings.TrimSpace(*in.Email))
		}
		if len(in.Tags) > 20 {
			v.Add("tags", "at most 20 tags")
		}
		if f := v.Result(); f != nil {
			return Relationship{}, httpx.Invalid(f)
		}
		if err := checkMember(ctx, tx, "owner_user_id", in.OwnerUserID); err != nil {
			return Relationship{}, err
		}
		before, err := loadRelationship(ctx, tx, p, id)
		if err != nil {
			return before, err
		}
		var tags []string
		if in.Tags != nil {
			seen := map[string]bool{}
			tags = []string{}
			for _, t := range in.Tags {
				t = strings.ToLower(strings.TrimSpace(t))
				if t != "" && !seen[t] {
					seen[t] = true
					tags = append(tags, t)
				}
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE customers SET name = coalesce($2, name), email = coalesce($3, email), phone = coalesce($4, phone),
			delivery_address = coalesce($5, delivery_address), source = coalesce($6, source), tags = coalesce($7, tags),
			notes = coalesce($8, notes), owner_user_id = coalesce($9, owner_user_id) WHERE id = $1`,
			id, trimPtr(in.Name), trimPtr(in.Email), trimPtr(in.Phone), in.DeliveryAddress, trimPtr(in.Source), tags, in.Notes, in.OwnerUserID); err != nil {
			return before, err
		}
		after, err := loadRelationship(ctx, tx, p, id)
		if err != nil {
			return after, err
		}
		if in.OwnerUserID != nil && (before.OwnerUserID == nil || *before.OwnerUserID != *in.OwnerUserID) {
			if err := notify.User(ctx, tx, in.OwnerUserID, notify.Msg{Kind: "customer.assigned", Title: "You now look after " + after.Name,
				Link: "/crm/customers/" + id.String(), EntityType: "customer", EntityID: &id}); err != nil {
				return after, err
			}
		}
		before.Commercial, after.Commercial = nil, nil
		return after, audit.Record(ctx, tx, "customer.update", "customer", id.String(), before, after)
	})
}

func (h *Handler) listContacts(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Contact], error) {
		rows, err := database.Collect[Contact](tx.Query(ctx, contactSelect+` WHERE customer_id = $1 ORDER BY is_primary DESC, name`, id))
		return httpx.List[Contact]{Data: rows}, err
	})
}

type ContactInput struct {
	Name      *string `json:"name"`
	Role      *string `json:"role"`
	Email     *string `json:"email"`
	Phone     *string `json:"phone"`
	IsPrimary *bool   `json:"is_primary"`
	Notes     *string `json:"notes"`
}

func (in ContactInput) check(create bool) error {
	v := validate.V{}
	if create && in.Name == nil {
		v.Add("name", "is required")
	}
	if in.Name != nil {
		v.Required("name", strings.TrimSpace(*in.Name))
	}
	if in.Email != nil && strings.TrimSpace(*in.Email) != "" {
		v.Email("email", strings.TrimSpace(*in.Email))
	}
	if f := v.Result(); f != nil {
		return httpx.Invalid(f)
	}
	return nil
}

func (h *Handler) createContact(w http.ResponseWriter, r *http.Request) {
	customer, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ContactInput) (Contact, error) {
		if err := in.check(true); err != nil {
			return Contact{}, err
		}
		primary := in.IsPrimary != nil && *in.IsPrimary
		if primary {
			if _, err := tx.Exec(ctx, `UPDATE customer_contacts SET is_primary = false WHERE customer_id = $1`, customer); err != nil {
				return Contact{}, err
			}
		}
		var id uuid.UUID
		err := tx.QueryRow(ctx, `INSERT INTO customer_contacts (business_id, customer_id, name, role, email, phone, is_primary, notes)
			VALUES ($1,$2,$3,$4,$5,$6,$7 OR NOT EXISTS (SELECT 1 FROM customer_contacts WHERE customer_id = $2 AND is_primary),$8) RETURNING id`,
			p.BusinessID, customer, strings.TrimSpace(*in.Name), trimPtr(in.Role), trimPtr(in.Email), trimPtr(in.Phone), primary, in.Notes).Scan(&id)
		if pe, ok := database.PgError(err); ok && pe.Code == "23503" {
			return Contact{}, httpx.NotFound("customer")
		}
		if err != nil {
			return Contact{}, err
		}
		c, err := database.One[Contact](tx.Query(ctx, contactSelect+` WHERE id = $1`, id))
		if err != nil {
			return c, err
		}
		return c, audit.Record(ctx, tx, "customer.contact_add", "customer", customer.String(), nil, c)
	})
}

func (h *Handler) updateContact(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ContactInput) (Contact, error) {
		if err := in.check(false); err != nil {
			return Contact{}, err
		}
		before, err := database.One[Contact](tx.Query(ctx, contactSelect+` WHERE id = $1`, id))
		if database.NotFound(err) {
			return before, httpx.NotFound("contact")
		}
		if err != nil {
			return before, err
		}
		if in.IsPrimary != nil && *in.IsPrimary {
			if _, err := tx.Exec(ctx, `UPDATE customer_contacts SET is_primary = false WHERE customer_id = $1 AND id <> $2`, before.CustomerID, id); err != nil {
				return before, err
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE customer_contacts SET name = coalesce($2, name), role = coalesce($3, role), email = coalesce($4, email),
			phone = coalesce($5, phone), is_primary = coalesce($6, is_primary), notes = coalesce($7, notes) WHERE id = $1`,
			id, trimPtr(in.Name), trimPtr(in.Role), trimPtr(in.Email), trimPtr(in.Phone), in.IsPrimary, in.Notes); err != nil {
			return before, err
		}
		after, err := database.One[Contact](tx.Query(ctx, contactSelect+` WHERE id = $1`, id))
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "customer.contact_update", "customer", before.CustomerID.String(), before, after)
	})
}

func (h *Handler) deleteContact(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, http.StatusNoContent, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		before, err := database.One[Contact](tx.Query(ctx, contactSelect+` WHERE id = $1`, id))
		if database.NotFound(err) {
			return nil, httpx.NotFound("contact")
		}
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM customer_contacts WHERE id = $1`, id); err != nil {
			return nil, err
		}
		return nil, audit.Record(ctx, tx, "customer.contact_remove", "customer", before.CustomerID.String(), before, nil)
	})
}

// ---------------------------------------------------------------------------------------------
// Timelines
// ---------------------------------------------------------------------------------------------

// customerTimeline is everything that happened with a customer, newest first. Invoices and
// payments appear only for callers who may see sales.
func (h *Handler) customerTimeline(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[activity.Item], error) {
		if err := activity.CanSee(ctx, tx, p, "customer", id); err != nil {
			return httpx.List[activity.Item]{}, err
		}
		rows, err := database.Collect[activity.Item](tx.Query(ctx, `
			SELECT * FROM (
			  SELECT i.occurred_at AS at, 'interaction:' || i.kind AS kind, i.subject AS title, i.body AS detail, u.full_name AS actor_name,
			         'interaction' AS entity_type, i.id AS entity_id, NULL::bigint AS amount_cents
			  FROM interactions i JOIN users u ON u.id = i.created_by WHERE i.customer_id = $1
			UNION ALL
			  SELECT t.created_at, 'task:created', t.title, 'Task ' || t.number || coalesce(', due ' || to_char(t.due_date, 'DD Mon YYYY'), ''),
			         u.full_name, 'task', t.id, NULL FROM tasks t JOIN users u ON u.id = t.created_by WHERE t.customer_id = $1
			UNION ALL
			  SELECT t.completed_at, 'task:done', t.title, 'Task ' || t.number || ' completed', u.full_name, 'task', t.id, NULL
			  FROM tasks t LEFT JOIN users u ON u.id = t.completed_by WHERE t.customer_id = $1 AND t.completed_at IS NOT NULL
			UNION ALL
			  SELECT c.created_at, 'comment', 'Comment', c.body, u.full_name, 'customer', $1, NULL
			  FROM comments c JOIN users u ON u.id = c.author_id WHERE c.entity_type = 'customer' AND c.entity_id = $1
			UNION ALL
			  SELECT l.converted_at, 'lead:converted', 'Became a customer from lead ' || l.number, l.interest, u.full_name, 'lead', l.id, l.estimated_value_cents
			  FROM leads l LEFT JOIN users u ON u.id = l.converted_by WHERE l.customer_id = $1
			UNION ALL
			  SELECT pr.created_at, 'project:created', 'Project ' || pr.code || ': ' || pr.name, NULL, NULL, 'project', pr.id, NULL
			  FROM projects pr WHERE pr.customer_id = $1
			UNION ALL
			  SELECT i.issued_at, 'invoice:issued', 'Invoice ' || i.number || ' issued', 'Due ' || to_char(i.due_date, 'DD Mon YYYY'), u.full_name,
			         'invoice', i.id, i.total_cents
			  FROM invoices i LEFT JOIN users u ON u.id = i.created_by WHERE $2 AND i.customer_id = $1 AND i.issued_at IS NOT NULL
			UNION ALL
			  SELECT pm.created_at, 'payment:received', 'Payment received', pm.reference, u.full_name, 'payment', pm.id, pm.amount_cents
			  FROM payments pm LEFT JOIN users u ON u.id = pm.created_by WHERE $2 AND pm.customer_id = $1 AND pm.status = 'posted'
			UNION ALL
			  SELECT so.placed_at, 'store:order', 'Order ' || so.number || ' on ' || st.name,
			         CASE so.state WHEN 'paid' THEN 'Paid' WHEN 'pending' THEN 'Awaiting payment' WHEN 'partially_refunded' THEN 'Partly refunded'
			           WHEN 'refunded' THEN 'Refunded' ELSE 'Cancelled' END || ', ' || trim(to_char(so.item_count, 'FM999990.####')) || ' items',
			         NULL, 'store_order', so.id, so.total_cents
			  FROM store_orders so JOIN stores st ON st.id = so.store_id WHERE $3 AND so.customer_id = $1
			) t ORDER BY at DESC LIMIT 200`, id, p.Can(authz.SalesView), p.Can(authz.StoresView)))
		return httpx.List[activity.Item]{Data: rows}, err
	})
}

func (h *Handler) leadTimeline(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[activity.Item], error) {
		if err := activity.CanSee(ctx, tx, p, "lead", id); err != nil {
			return httpx.List[activity.Item]{}, err
		}
		rows, err := database.Collect[activity.Item](tx.Query(ctx, `
			SELECT * FROM (
			  SELECT h.changed_at AS at, 'stage' AS kind,
			         CASE WHEN h.from_stage_id IS NULL THEN 'Lead captured in ' || ts.name ELSE 'Moved from ' || fs.name || ' to ' || ts.name END AS title,
			         NULL::text AS detail, u.full_name AS actor_name, 'lead' AS entity_type, h.lead_id AS entity_id, NULL::bigint AS amount_cents
			  FROM lead_stage_history h JOIN pipeline_stages ts ON ts.id = h.to_stage_id LEFT JOIN pipeline_stages fs ON fs.id = h.from_stage_id
			  JOIN users u ON u.id = h.changed_by WHERE h.lead_id = $1
			UNION ALL
			  SELECT i.occurred_at, 'interaction:' || i.kind, i.subject, i.body, u.full_name, 'interaction', i.id, NULL
			  FROM interactions i JOIN users u ON u.id = i.created_by WHERE i.lead_id = $1
			UNION ALL
			  SELECT t.created_at, 'task:created', t.title, 'Task ' || t.number || coalesce(', due ' || to_char(t.due_date, 'DD Mon YYYY'), ''),
			         u.full_name, 'task', t.id, NULL FROM tasks t JOIN users u ON u.id = t.created_by WHERE t.lead_id = $1
			UNION ALL
			  SELECT t.completed_at, 'task:done', t.title, 'Task ' || t.number || ' completed', u.full_name, 'task', t.id, NULL
			  FROM tasks t LEFT JOIN users u ON u.id = t.completed_by WHERE t.lead_id = $1 AND t.completed_at IS NOT NULL
			UNION ALL
			  SELECT c.created_at, 'comment', 'Comment', c.body, u.full_name, 'lead', $1, NULL
			  FROM comments c JOIN users u ON u.id = c.author_id WHERE c.entity_type = 'lead' AND c.entity_id = $1
			) t ORDER BY at DESC, kind LIMIT 200`, id))
		return httpx.List[activity.Item]{Data: rows}, err
	})
}

// ---------------------------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------------------------

// Summary is the CRM headline: each figure has a matching filtered list.
type Summary struct {
	OpenLeads        int    `json:"open_leads" db:"open_leads"`
	OpenValueCents   int64  `json:"open_value_cents" db:"open_value_cents"`
	NewLeads30d      int    `json:"new_leads_30d" db:"new_leads_30d"`
	Won90d           int    `json:"won_90d" db:"won_90d"`
	Lost90d          int    `json:"lost_90d" db:"lost_90d"`
	ConversionRateBP *int64 `json:"conversion_rate_bp" db:"-"`
	ActionsOverdue   int    `json:"actions_overdue" db:"actions_overdue"`
	ActionsToday     int    `json:"actions_today" db:"actions_today"`
	FollowUpsOverdue int    `json:"follow_ups_overdue" db:"follow_ups_overdue"`
	Customers        int    `json:"customers" db:"customers"`
	CustomersNew90d  int    `json:"customers_new_90d" db:"customers_new_90d"`
	Untouched60d     int    `json:"customers_untouched_60d" db:"customers_untouched_60d"`
	Definition       string `json:"definition" db:"-"`
}

func (h *Handler) summary(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Summary, error) {
		s, err := database.One[Summary](tx.Query(ctx, `
			SELECT count(*) FILTER (WHERE l.archived_at IS NULL AND s.outcome = 'open') AS open_leads,
			       coalesce(sum(l.estimated_value_cents) FILTER (WHERE l.archived_at IS NULL AND s.outcome = 'open'), 0) AS open_value_cents,
			       count(*) FILTER (WHERE l.created_at > now() - interval '30 days') AS new_leads_30d,
			       count(*) FILTER (WHERE s.outcome = 'won' AND l.closed_at > now() - interval '90 days') AS won_90d,
			       count(*) FILTER (WHERE s.outcome = 'lost' AND l.closed_at > now() - interval '90 days') AS lost_90d,
			       count(*) FILTER (WHERE l.archived_at IS NULL AND s.outcome = 'open' AND l.next_action_date < $1) AS actions_overdue,
			       count(*) FILTER (WHERE l.archived_at IS NULL AND s.outcome = 'open' AND l.next_action_date = $1) AS actions_today,
			       (SELECT count(*) FROM tasks t WHERE 'follow-up' = ANY(t.labels) AND t.status IN ('todo','in_progress','blocked') AND t.due_date < $1) AS follow_ups_overdue,
			       (SELECT count(*) FROM customers WHERE is_active) AS customers,
			       (SELECT count(*) FROM customers WHERE is_active AND created_at > now() - interval '90 days') AS customers_new_90d,
			       (SELECT count(*) FROM customers c WHERE c.is_active
			          AND NOT EXISTS (SELECT 1 FROM interactions i WHERE i.customer_id = c.id AND i.occurred_at > now() - interval '60 days')) AS customers_untouched_60d
			FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id`, web.Today()))
		if err != nil {
			return s, err
		}
		if decided := s.Won90d + s.Lost90d; decided > 0 {
			bp := int64(s.Won90d) * 10000 / int64(decided)
			s.ConversionRateBP = &bp
		}
		s.Definition = "Conversion rate: leads won divided by leads won or lost in the last 90 days, by the date they closed. Open leads are excluded."
		return s, nil
	})
}

// CustomerRow is a customer as the Business workspace lists them: the relationship, not the
// balance. Finance lists the same customers with what they owe.
type CustomerRow struct {
	ID                uuid.UUID  `json:"id" db:"id"`
	Name              string     `json:"name" db:"name"`
	Email             *string    `json:"email" db:"email"`
	Phone             *string    `json:"phone" db:"phone"`
	Tags              []string   `json:"tags" db:"tags"`
	Source            *string    `json:"source" db:"source"`
	IsActive          bool       `json:"is_active" db:"is_active"`
	OwnerUserID       *uuid.UUID `json:"owner_user_id" db:"owner_user_id"`
	OwnerName         *string    `json:"owner_name" db:"owner_name"`
	PrimaryContact    *string    `json:"primary_contact" db:"primary_contact"`
	LastInteractionAt *time.Time `json:"last_interaction_at" db:"last_interaction_at"`
	OpenTasks         int        `json:"open_tasks" db:"open_tasks"`
	ActiveProjects    int        `json:"active_projects" db:"active_projects"`
	OpenLeads         int        `json:"open_leads" db:"open_leads"`
	CreatedAt         time.Time  `json:"created_at" db:"created_at"`
}

// listCustomerRelationships filters: q, owner (me or a user id), tag, untouched (days without an
// interaction; 60 matches the summary tile) and include_archived.
func (h *Handler) listCustomerRelationships(w http.ResponseWriter, r *http.Request) {
	q, owner, tag := web.QString(r, "q"), web.QString(r, "owner"), web.QString(r, "tag")
	untouched, err := web.QInt(r, "untouched", 0, 0, 3650)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	all := web.QString(r, "include_archived") == "true"
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[CustomerRow], error) {
		var ownerID *uuid.UUID
		switch owner {
		case "", "all":
		case "me":
			ownerID = &p.UserID
		default:
			id, err := uuid.Parse(owner)
			if err != nil {
				return httpx.List[CustomerRow]{}, httpx.BadRequest("invalid_query", "owner must be me, all or a user id")
			}
			ownerID = &id
		}
		rows, err := database.Collect[CustomerRow](tx.Query(ctx, `
			SELECT c.id, c.name, c.email, c.phone, coalesce(c.tags, '{}') AS tags, c.source, c.is_active, c.owner_user_id, u.full_name AS owner_name, c.created_at,
			       (SELECT cc.name FROM customer_contacts cc WHERE cc.customer_id = c.id ORDER BY cc.is_primary DESC, cc.created_at LIMIT 1) AS primary_contact,
			       (SELECT max(i.occurred_at) FROM interactions i WHERE i.customer_id = c.id) AS last_interaction_at,
			       (SELECT count(*) FROM tasks t WHERE t.customer_id = c.id AND t.status IN ('todo','in_progress','blocked')) AS open_tasks,
			       (SELECT count(*) FROM projects pr WHERE pr.customer_id = c.id AND pr.status IN ('planned','active','on_hold')) AS active_projects,
			       (SELECT count(*) FROM leads l JOIN pipeline_stages s ON s.id = l.stage_id WHERE l.customer_id = c.id AND l.archived_at IS NULL AND s.outcome = 'open') AS open_leads
			FROM customers c LEFT JOIN users u ON u.id = c.owner_user_id
			WHERE ($1 OR c.is_active)
			  AND ($2 = '' OR c.name ILIKE '%' || $2 || '%' OR c.email ILIKE '%' || $2 || '%' OR c.phone ILIKE '%' || $2 || '%')
			  AND ($3::uuid IS NULL OR c.owner_user_id = $3) AND ($4 = '' OR $4 = ANY(c.tags))
			  AND ($5 = 0 OR (c.is_active AND NOT EXISTS (SELECT 1 FROM interactions i WHERE i.customer_id = c.id AND i.occurred_at > now() - make_interval(days => $5))))
			ORDER BY c.name LIMIT 1000`, all, q, ownerID, tag, untouched))
		return httpx.List[CustomerRow]{Data: rows}, err
	})
}

func trimPtr(s *string) *string {
	if s == nil {
		return nil
	}
	t := strings.TrimSpace(*s)
	return &t
}
