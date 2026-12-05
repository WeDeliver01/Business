// Package activity owns what every business record shares: comments, who may see a record, and
// the business-wide activity feed read from the audit trail.
package activity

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
)

type Handler struct{ db *database.DB }

func NewHandler(db *database.DB) *Handler { return &Handler{db: db} }

func (h *Handler) Routes(r chi.Router) {
	r.Get("/comments", h.listComments)
	r.Post("/comments", h.createComment)
	r.Patch("/comments/{id}", h.editComment)
	r.Delete("/comments/{id}", h.deleteComment)
	r.With(authz.Require(authz.DashboardView)).Get("/activity", h.feed)
	r.Get("/notifications/feed", h.notifications)
}

// Item is one entry in a timeline or feed: something that happened to a record, when and by whom.
type Item struct {
	At          time.Time  `json:"at" db:"at"`
	Kind        string     `json:"kind" db:"kind"`
	Title       string     `json:"title" db:"title"`
	Detail      *string    `json:"detail" db:"detail"`
	ActorName   *string    `json:"actor_name" db:"actor_name"`
	EntityType  *string    `json:"entity_type" db:"entity_type"`
	EntityID    *uuid.UUID `json:"entity_id" db:"entity_id"`
	AmountCents *int64     `json:"amount_cents" db:"amount_cents"`
}

// EntityTypes are the record families that take comments.
var EntityTypes = []string{"task", "project", "lead", "customer", "supplier", "employee", "asset", "workflow_run"}

// CanSee returns nil when the caller may see the record, NotFound when it does not exist in this
// business, and Forbidden otherwise. It is the one place record visibility is decided for
// records shared across modules.
func CanSee(ctx context.Context, tx pgx.Tx, p *authz.Principal, entityType string, id uuid.UUID) error {
	var exists, own bool
	var err error
	switch entityType {
	case "task":
		err = tx.QueryRow(ctx, `SELECT true, coalesce(assignee_user_id = $2 OR created_by = $2, false) FROM tasks WHERE id = $1`, id, p.UserID).Scan(&exists, &own)
		if err == nil && (own || p.Can(authz.WorkView)) {
			return nil
		}
	case "project":
		err = tx.QueryRow(ctx, `SELECT true, coalesce(owner_user_id = $2 OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id = p.id AND m.user_id = $2)
			OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.assignee_user_id = $2), false)
			FROM projects p WHERE id = $1`, id, p.UserID).Scan(&exists, &own)
		if err == nil && (own || p.Can(authz.WorkView) || p.Can(authz.OperationsView)) {
			return nil
		}
	case "lead":
		err = tx.QueryRow(ctx, `SELECT true, coalesce(owner_user_id = $2, false) FROM leads WHERE id = $1`, id, p.UserID).Scan(&exists, &own)
		if err == nil && p.Can(authz.CRMView) {
			return nil
		}
	case "customer":
		err = tx.QueryRow(ctx, `SELECT true, coalesce(owner_user_id = $2, false) FROM customers WHERE id = $1`, id, p.UserID).Scan(&exists, &own)
		if err == nil && (p.Can(authz.CRMView) || p.Can(authz.SalesView)) {
			return nil
		}
	case "supplier":
		err = tx.QueryRow(ctx, `SELECT true, false FROM suppliers WHERE id = $1`, id).Scan(&exists, &own)
		if err == nil && (p.Can(authz.PurchasesView) || p.Can(authz.ProcurementView)) {
			return nil
		}
	case "employee":
		err = tx.QueryRow(ctx, `SELECT true, coalesce(user_id = $2, false) FROM employees WHERE id = $1`, id, p.UserID).Scan(&exists, &own)
		if err == nil && (own || p.Can(authz.TeamView)) {
			return nil
		}
	case "asset":
		err = tx.QueryRow(ctx, `SELECT true, coalesce((SELECT e.user_id = $2 FROM employees e WHERE e.id = a.custodian_id), false)
			FROM asset_register a WHERE id = $1`, id, p.UserID).Scan(&exists, &own)
		if err == nil && (own || p.Can(authz.AssetsView)) {
			return nil
		}
	case "workflow_run":
		err = tx.QueryRow(ctx, `SELECT true, coalesce(r.started_by = $2 OR r.owner_user_id = $2
			OR EXISTS (SELECT 1 FROM workflow_run_steps s WHERE s.run_id = r.id AND s.assignee_user_id = $2), false)
			FROM workflow_runs r WHERE id = $1`, id, p.UserID).Scan(&exists, &own)
		if err == nil && (own || p.Can(authz.WorkflowsManage) || p.Can(authz.WorkView)) {
			return nil
		}
	default:
		return httpx.Invalid(map[string]string{"entity_type": "must be one of " + strings.Join(EntityTypes, ", ")})
	}
	if database.NotFound(err) {
		return httpx.NotFound(strings.ReplaceAll(entityType, "_", " "))
	}
	if err != nil {
		return err
	}
	return httpx.Forbidden("you cannot see this %s", strings.ReplaceAll(entityType, "_", " "))
}

type Comment struct {
	ID         uuid.UUID  `json:"id" db:"id"`
	EntityType string     `json:"entity_type" db:"entity_type"`
	EntityID   uuid.UUID  `json:"entity_id" db:"entity_id"`
	Body       string     `json:"body" db:"body"`
	AuthorID   uuid.UUID  `json:"author_id" db:"author_id"`
	AuthorName string     `json:"author_name" db:"author_name"`
	CreatedAt  time.Time  `json:"created_at" db:"created_at"`
	EditedAt   *time.Time `json:"edited_at" db:"edited_at"`
}

const commentSelect = `SELECT c.id, c.entity_type, c.entity_id, c.body, c.author_id, u.full_name AS author_name, c.created_at, c.edited_at
	FROM comments c JOIN users u ON u.id = c.author_id`

func entityParams(r *http.Request) (string, uuid.UUID, error) {
	t := web.QString(r, "entity_type")
	id, err := web.QUUID(r, "entity_id")
	if err != nil {
		return "", uuid.Nil, err
	}
	if t == "" || id == nil {
		return "", uuid.Nil, httpx.BadRequest("invalid_query", "entity_type and entity_id are required")
	}
	return t, *id, nil
}

func (h *Handler) listComments(w http.ResponseWriter, r *http.Request) {
	t, id, err := entityParams(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Comment], error) {
		if err := CanSee(ctx, tx, p, t, id); err != nil {
			return httpx.List[Comment]{}, err
		}
		rows, err := database.Collect[Comment](tx.Query(ctx, commentSelect+` WHERE c.entity_type = $1 AND c.entity_id = $2 ORDER BY c.created_at`, t, id))
		return httpx.List[Comment]{Data: rows}, err
	})
}

type CommentInput struct {
	EntityType string    `json:"entity_type"`
	EntityID   uuid.UUID `json:"entity_id"`
	Body       string    `json:"body"`
}

func (h *Handler) createComment(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in CommentInput) (Comment, error) {
		v := validate.V{}
		v.Required("body", strings.TrimSpace(in.Body))
		v.MaxLen("body", in.Body, 5000)
		if f := v.Result(); f != nil {
			return Comment{}, httpx.Invalid(f)
		}
		if err := CanSee(ctx, tx, p, in.EntityType, in.EntityID); err != nil {
			return Comment{}, err
		}
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO comments (business_id, entity_type, entity_id, body, author_id) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
			p.BusinessID, in.EntityType, in.EntityID, strings.TrimSpace(in.Body), p.UserID).Scan(&id); err != nil {
			return Comment{}, err
		}
		c, err := database.One[Comment](tx.Query(ctx, commentSelect+` WHERE c.id = $1`, id))
		if err != nil {
			return c, err
		}
		if err := notifyWatchers(ctx, tx, c); err != nil {
			return c, err
		}
		return c, audit.Record(ctx, tx, "comment.create", in.EntityType, in.EntityID.String(), nil, map[string]any{"comment_id": id})
	})
}

// notifyWatchers tells the people responsible for a record that someone commented on it.
func notifyWatchers(ctx context.Context, tx pgx.Tx, c Comment) error {
	var q, link, label string
	switch c.EntityType {
	case "task":
		q, link = `SELECT DISTINCT u FROM tasks, unnest(ARRAY[assignee_user_id, created_by]) u WHERE id = $1 AND u IS NOT NULL`, "/work/tasks/"+c.EntityID.String()
		label = "a task"
	case "project":
		q, link = `SELECT owner_user_id FROM projects WHERE id = $1 AND owner_user_id IS NOT NULL
			UNION SELECT user_id FROM project_members WHERE project_id = $1`, "/work/projects/"+c.EntityID.String()
		label = "a project"
	case "lead":
		q, link = `SELECT owner_user_id FROM leads WHERE id = $1 AND owner_user_id IS NOT NULL`, "/crm/leads/"+c.EntityID.String()
		label = "a lead"
	case "customer":
		q, link = `SELECT owner_user_id FROM customers WHERE id = $1 AND owner_user_id IS NOT NULL`, "/crm/customers/"+c.EntityID.String()
		label = "a customer"
	default:
		return nil
	}
	rows, err := tx.Query(ctx, q, c.EntityID)
	if err != nil {
		return err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
	if err != nil {
		return err
	}
	body := c.Body
	if len(body) > 140 {
		body = body[:140] + "..."
	}
	for _, u := range ids {
		if err := notify.User(ctx, tx, &u, notify.Msg{Kind: "comment", Title: c.AuthorName + " commented on " + label, Body: body,
			Link: link, EntityType: c.EntityType, EntityID: &c.EntityID}); err != nil {
			return err
		}
	}
	return nil
}

type CommentEdit struct {
	Body string `json:"body"`
}

func (h *Handler) editComment(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in CommentEdit) (Comment, error) {
		if strings.TrimSpace(in.Body) == "" {
			return Comment{}, httpx.Invalid(map[string]string{"body": "is required"})
		}
		before, err := database.One[Comment](tx.Query(ctx, commentSelect+` WHERE c.id = $1`, id))
		if database.NotFound(err) {
			return before, httpx.NotFound("comment")
		}
		if err != nil {
			return before, err
		}
		if before.AuthorID != p.UserID {
			return before, httpx.Forbidden("only the author can edit a comment")
		}
		if _, err := tx.Exec(ctx, `UPDATE comments SET body = $2, edited_at = now() WHERE id = $1`, id, strings.TrimSpace(in.Body)); err != nil {
			return before, err
		}
		after, err := database.One[Comment](tx.Query(ctx, commentSelect+` WHERE c.id = $1`, id))
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "comment.edit", before.EntityType, before.EntityID.String(), before, after)
	})
}

func (h *Handler) deleteComment(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, http.StatusNoContent, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		c, err := database.One[Comment](tx.Query(ctx, commentSelect+` WHERE c.id = $1`, id))
		if database.NotFound(err) {
			return nil, httpx.NotFound("comment")
		}
		if err != nil {
			return nil, err
		}
		if c.AuthorID != p.UserID && p.Role != "owner" && p.Role != "administrator" {
			return nil, httpx.Forbidden("only the author or an administrator can delete a comment")
		}
		if _, err := tx.Exec(ctx, `DELETE FROM comments WHERE id = $1`, id); err != nil {
			return nil, err
		}
		return nil, audit.Record(ctx, tx, "comment.delete", c.EntityType, c.EntityID.String(), c, nil)
	})
}

// feedRules maps audited record families to the permission needed to see their activity. Families
// not listed (security events, settings) stay in the audit log for people with audit.view.
var feedRules = map[string][]authz.Permission{
	"lead": {authz.CRMView}, "customer": {authz.CRMView, authz.SalesView}, "interaction": {authz.CRMView},
	"task": {authz.WorkView}, "project": {authz.WorkView, authz.OperationsView}, "milestone": {authz.WorkView},
	"employee": {authz.TeamView}, "team": {authz.TeamView}, "leave_request": {authz.LeaveApprove, authz.TeamManage},
	"workflow_run": {authz.WorkflowsManage, authz.WorkView}, "workflow_template": {authz.WorkflowsManage},
	"asset": {authz.AssetsView}, "stock_movement": {authz.InventoryView}, "product": {authz.InventoryView, authz.OperationsView},
	"supplier": {authz.PurchasesView, authz.ProcurementView}, "purchase_request": {authz.ProcurementView},
	"purchase_order": {authz.ProcurementView}, "invoice": {authz.SalesView}, "bill": {authz.PurchasesView},
	"payment": {authz.SalesView, authz.PurchasesView}, "journal_entry": {authz.LedgerView}, "document": {authz.DocumentsView},
}

// FeedEntry is an audit event phrased for people.
type FeedEntry struct {
	ID         int64     `json:"id" db:"id"`
	At         time.Time `json:"at" db:"created_at"`
	Action     string    `json:"action" db:"action"`
	Summary    string    `json:"summary" db:"-"`
	EntityType string    `json:"entity_type" db:"entity_type"`
	EntityID   *string   `json:"entity_id" db:"entity_id"`
	ActorName  *string   `json:"actor_name" db:"actor_name"`
	Label      *string   `json:"label" db:"label"`
}

func (h *Handler) feed(w http.ResponseWriter, r *http.Request) {
	limit, err := web.QInt(r, "limit", 30, 1, 100)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[FeedEntry], error) {
		var types []string
		for t, perms := range feedRules {
			for _, perm := range perms {
				if p.Can(perm) {
					types = append(types, t)
					break
				}
			}
		}
		rows, err := database.Collect[FeedEntry](tx.Query(ctx, `
			SELECT a.id, a.created_at, a.action, a.entity_type, a.entity_id, u.full_name AS actor_name,
			       coalesce(a.after->>'number', a.after->>'title', a.after->>'name', a.after->>'full_name', a.after->>'contact_name',
			                a.before->>'number', a.before->>'title', a.before->>'name') AS label
			FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
			WHERE a.entity_type = ANY($1) AND a.action NOT LIKE 'comment.%'
			ORDER BY a.created_at DESC, a.id DESC LIMIT $2`, types, limit))
		for i := range rows {
			rows[i].Summary = Phrase(rows[i].Action)
		}
		return httpx.List[FeedEntry]{Data: rows}, err
	})
}

// Phrase turns "purchase_order.approve" into "approved a purchase order".
func Phrase(action string) string {
	entity, verb, ok := strings.Cut(action, ".")
	if !ok {
		return action
	}
	past := map[string]string{"create": "created", "update": "updated", "delete": "deleted", "approve": "approved", "reject": "rejected",
		"cancel": "cancelled", "complete": "completed", "reopen": "reopened", "convert": "converted", "stage": "moved",
		"assign": "assigned", "issue": "issued", "void": "voided", "post": "posted", "submit": "submitted", "close": "closed",
		"receive": "received goods on", "archive": "archived", "decide": "decided", "start": "started", "step": "completed a step on",
		"record": "recorded", "upload": "uploaded", "reverse": "reversed", "move": "moved", "link": "linked", "stocktake": "counted"}[verb]
	if past == "" {
		past = strings.ReplaceAll(verb, "_", " ")
	}
	noun := strings.ReplaceAll(entity, "_", " ")
	article := "a"
	if strings.ContainsAny(noun[:1], "aeiou") {
		article = "an"
	}
	return past + " " + article + " " + noun
}

// Notification is an in-app message with the record it points to.
type Notification struct {
	ID         uuid.UUID  `json:"id" db:"id"`
	Kind       string     `json:"kind" db:"kind"`
	Title      string     `json:"title" db:"title"`
	Body       *string    `json:"body" db:"body"`
	Link       *string    `json:"link" db:"link"`
	EntityType *string    `json:"entity_type" db:"entity_type"`
	EntityID   *uuid.UUID `json:"entity_id" db:"entity_id"`
	ReadAt     *time.Time `json:"read_at" db:"read_at"`
	CreatedAt  time.Time  `json:"created_at" db:"created_at"`
}

// notifications is the notification centre: everything for the caller, newest first, filterable
// to unread.
func (h *Handler) notifications(w http.ResponseWriter, r *http.Request) {
	unread := web.QString(r, "unread") == "true"
	limit, err := web.QInt(r, "limit", 100, 1, 200)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Notification], error) {
		rows, err := database.Collect[Notification](tx.Query(ctx, `
			SELECT id, kind, title, body, link, entity_type, entity_id, read_at, created_at FROM notifications
			WHERE (user_id IS NULL OR user_id = $1) AND (NOT $2 OR read_at IS NULL)
			ORDER BY created_at DESC LIMIT $3`, p.UserID, unread, limit))
		return httpx.List[Notification]{Data: rows}, err
	})
}
