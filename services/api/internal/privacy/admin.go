package privacy

import (
	"context"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/mailer"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

// ---- documents ---------------------------------------------------------------------------------

func (h *Handler) adminDocuments(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[PolicyDocument], error) {
		rows, err := database.Collect[PolicyDocument](tx.Query(ctx, `SELECT id, document_type, version, title, summary, '' AS content, material, legal_reviewed, status,
			effective_at, published_at, created_at, updated_at FROM legal_documents
			ORDER BY array_position($1::text[], document_type), created_at DESC`, DocumentTypes))
		return httpx.List[PolicyDocument]{Data: rows}, err
	})
}

func (h *Handler) adminDocument(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*PolicyDocument, error) {
		id, err := web.ID(r, "documentID")
		if err != nil {
			return nil, err
		}
		d, err := database.One[PolicyDocument](tx.Query(ctx, `SELECT `+docCols+` FROM legal_documents WHERE id = $1`, id))
		return &d, err
	})
}

type DocumentInput struct {
	DocumentType  string `json:"document_type"`
	Version       string `json:"version"`
	Title         string `json:"title"`
	Summary       string `json:"summary"`
	Content       string `json:"content"`
	Material      bool   `json:"material"`
	LegalReviewed bool   `json:"legal_reviewed"`
}

func (in *DocumentInput) Validate() map[string]string {
	in.Title, in.Version, in.Summary = strings.TrimSpace(in.Title), strings.TrimSpace(in.Version), strings.TrimSpace(in.Summary)
	v := validate.V{}
	v.OneOf("document_type", in.DocumentType, DocumentTypes...)
	v.Required("version", in.Version)
	v.Required("title", in.Title)
	v.Required("summary", in.Summary)
	if len(strings.TrimSpace(in.Content)) < 50 {
		v.Add("content", "write the document")
	}
	v.MaxLen("content", in.Content, 200_000)
	return v.Result()
}

func (h *Handler) adminCreateDocument(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in DocumentInput) (*PolicyDocument, error) {
		d, err := database.One[PolicyDocument](tx.Query(ctx, `INSERT INTO legal_documents (document_type, version, title, summary, content, material, legal_reviewed, created_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING `+docCols, in.DocumentType, in.Version, in.Title, in.Summary, in.Content, in.Material, in.LegalReviewed, p.UserID))
		if database.IsUnique(err, "") {
			return nil, httpx.Conflict("version_exists", "version %s of this document already exists", in.Version)
		}
		if err != nil {
			return nil, err
		}
		return &d, audit.Platform(ctx, tx, "legal.draft", "legal_document", d.ID.String(), nil, map[string]any{"type": d.DocumentType, "version": d.Version})
	})
}

func (h *Handler) adminUpdateDocument(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in DocumentInput) (*PolicyDocument, error) {
		id, err := web.ID(r, "documentID")
		if err != nil {
			return nil, err
		}
		d, err := database.One[PolicyDocument](tx.Query(ctx, `UPDATE legal_documents SET version = $2, title = $3, summary = $4, content = $5, material = $6, legal_reviewed = $7
			WHERE id = $1 AND status = 'draft' AND document_type = $8 RETURNING `+docCols, id, in.Version, in.Title, in.Summary, in.Content, in.Material, in.LegalReviewed, in.DocumentType))
		if database.NotFound(err) {
			return nil, httpx.Conflict("not_draft", "only a draft of this document can be edited; published wording never changes")
		}
		if err != nil {
			return nil, err
		}
		return &d, audit.Platform(ctx, tx, "legal.edit", "legal_document", d.ID.String(), nil, map[string]any{"version": d.Version})
	})
}

func (h *Handler) adminDeleteDocument(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 204, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		id, err := web.ID(r, "documentID")
		if err != nil {
			return nil, err
		}
		tag, err := tx.Exec(ctx, `DELETE FROM legal_documents WHERE id = $1 AND status = 'draft'`, id)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, httpx.Conflict("not_draft", "only a draft can be deleted")
		}
		return nil, audit.Platform(ctx, tx, "legal.delete_draft", "legal_document", id.String(), nil, nil)
	})
}

// PublishResult says what publishing did.
type PublishResult struct {
	Document PolicyDocument `json:"document"`
	// Notified is how many people will be emailed and asked to acknowledge it (material only).
	Notified int64 `json:"notified"`
}

// adminPublish makes a draft the current version and retires the one before. A material version
// is queued for email to every account, and everyone must acknowledge it on their next visit
// before processing that depends on it continues.
func (h *Handler) adminPublish(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*PublishResult, error) {
		id, err := web.ID(r, "documentID")
		if err != nil {
			return nil, err
		}
		var docType, status string
		var reviewed bool
		if err := tx.QueryRow(ctx, `SELECT document_type, status, legal_reviewed FROM legal_documents WHERE id = $1 FOR UPDATE`, id).Scan(&docType, &status, &reviewed); err != nil {
			if database.NotFound(err) {
				return nil, httpx.NotFound("document")
			}
			return nil, err
		}
		if status != "draft" {
			return nil, httpx.Conflict("not_draft", "this version is already %s", status)
		}
		if !reviewed {
			return nil, httpx.Unprocessable("legal_review_required", "mark the wording as approved by counsel before publishing it")
		}
		if _, err := tx.Exec(ctx, `UPDATE legal_documents SET status = 'retired' WHERE document_type = $1 AND status = 'published'`, docType); err != nil {
			return nil, err
		}
		out := &PublishResult{}
		if out.Document, err = database.One[PolicyDocument](tx.Query(ctx, `UPDATE legal_documents SET status = 'published', published_at = now(), effective_at = now(), published_by = $2
			WHERE id = $1 RETURNING `+docCols, id, p.UserID)); err != nil {
			return nil, err
		}
		if out.Document.Material {
			tag, err := tx.Exec(ctx, `INSERT INTO legal_document_notices (document_id, user_id) SELECT $1, id FROM users ON CONFLICT DO NOTHING`, id)
			if err != nil {
				return nil, err
			}
			out.Notified = tag.RowsAffected()
		}
		out.Document.Content = ""
		return out, audit.Platform(ctx, tx, "legal.publish", "legal_document", id.String(), nil,
			map[string]any{"type": docType, "version": out.Document.Version, "material": out.Document.Material})
	})
}

// Run sends the update notices queued by publishing, until ctx is cancelled.
func (s *Service) Run(ctx context.Context) {
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for {
		if _, err := s.SendNotices(ctx); err != nil && ctx.Err() == nil {
			slog.WarnContext(ctx, "legal notices", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// SendNotices emails a batch of queued document updates. Each row is claimed by the update that
// marks it sent, so two API instances never send the same email.
func (s *Service) SendNotices(ctx context.Context) (int, error) {
	type notice struct {
		Email, Name, Title, Version, Summary, DocType string
	}
	var batch []notice
	err := s.db.Tx(ctx, database.Scope{}, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `
			WITH claimed AS (
			  SELECT document_id, user_id FROM legal_document_notices WHERE sent_at IS NULL ORDER BY created_at LIMIT 100 FOR UPDATE SKIP LOCKED)
			UPDATE legal_document_notices n SET sent_at = now() FROM claimed c, users u, legal_documents d
			WHERE n.document_id = c.document_id AND n.user_id = c.user_id AND u.id = n.user_id AND d.id = n.document_id
			RETURNING u.email::text, u.full_name, d.title, d.version, d.summary, d.document_type`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var n notice
			if err := rows.Scan(&n.Email, &n.Name, &n.Title, &n.Version, &n.Summary, &n.DocType); err != nil {
				return err
			}
			batch = append(batch, n)
		}
		return rows.Err()
	})
	if err != nil {
		return 0, err
	}
	for _, n := range batch {
		e := mailer.Email{Site: s.cfg.PublicURL, Footer: "Sent to " + n.Email + " about your Mind your Business account. This is a service message, sent whatever your marketing choices."}
		e.Eyebrow = n.Title + ", version " + n.Version
		e.Title = "We have updated our " + n.Title
		e.Lead = []string{"Hello " + n.Name + ", we have published a new version of our " + n.Title + ". You will be asked to read and acknowledge it the next time you sign in."}
		e.Panels = []mailer.Panel{{Title: "What changed", Rows: []mailer.Row{{Label: "Summary", Value: n.Summary}}}}
		e.Button = &mailer.Button{Label: "Read the " + n.Title, URL: s.cfg.PublicURL + "/legal/" + n.DocType}
		s.send(ctx, e.Message(n.Email, "Update to our "+n.Title))
	}
	return len(batch), nil
}

// ---- purposes ------------------------------------------------------------------------------------

func (h *Handler) adminPurposes(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Purpose], error) {
		rows, err := database.Collect[Purpose](tx.Query(ctx, `SELECT `+purposeCols+` FROM processing_purposes ORDER BY sort_order, code`))
		return httpx.List[Purpose]{Data: rows}, err
	})
}

type PurposeUpdate struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	LawfulBasis string `json:"lawful_basis"`
	BasisNote   string `json:"basis_note"`
	Active      bool   `json:"active"`
}

func (in *PurposeUpdate) Validate() map[string]string {
	v := validate.V{}
	v.Required("name", strings.TrimSpace(in.Name))
	v.Required("description", strings.TrimSpace(in.Description))
	v.OneOf("lawful_basis", in.LawfulBasis, "consent", "contract", "legal_obligation", "legitimate_interest", "acknowledgement")
	return v.Result()
}

func (h *Handler) adminUpdatePurpose(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in PurposeUpdate) (*Purpose, error) {
		id, err := web.ID(r, "purposeID")
		if err != nil {
			return nil, err
		}
		before, err := database.One[Purpose](tx.Query(ctx, `SELECT `+purposeCols+` FROM processing_purposes WHERE id = $1 FOR UPDATE`, id))
		if err != nil {
			return nil, err
		}
		// Moving a purpose onto consent would treat every past "in effect" as a consent nobody gave.
		if in.LawfulBasis == "consent" && before.LawfulBasis != "consent" {
			return nil, httpx.Unprocessable("basis_change", "a purpose cannot be moved onto consent: create a new purpose and collect consent for it")
		}
		after, err := database.One[Purpose](tx.Query(ctx, `UPDATE processing_purposes SET name = $2, description = $3, lawful_basis = $4, basis_note = $5, active = $6
			WHERE id = $1 RETURNING `+purposeCols, id, strings.TrimSpace(in.Name), strings.TrimSpace(in.Description), in.LawfulBasis, strings.TrimSpace(in.BasisNote), in.Active))
		if err != nil {
			return nil, err
		}
		return &after, audit.Platform(ctx, tx, "purpose.update", "processing_purpose", before.Code, nil,
			map[string]any{"before": map[string]any{"lawful_basis": before.LawfulBasis, "active": before.Active}, "after": map[string]any{"lawful_basis": after.LawfulBasis, "active": after.Active}})
	})
}

// ---- consent evidence ------------------------------------------------------------------------------

// ConsentEvidence is every decision a person made, for an access request or a dispute.
type ConsentEvidence struct {
	UserID   uuid.UUID          `json:"user_id"`
	Email    string             `json:"email"`
	Name     string             `json:"name"`
	Records  []PermissionRecord `json:"records"`
	Pending  []PolicyDocument   `json:"pending"`
	Requests []PrivacyRequest   `json:"requests"`
}

func (h *Handler) adminConsents(w http.ResponseWriter, r *http.Request) {
	email := web.QString(r, "email")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*ConsentEvidence, error) {
		if email == "" {
			return nil, httpx.BadRequest("invalid_query", "email is required")
		}
		out := &ConsentEvidence{}
		if err := tx.QueryRow(ctx, `SELECT id, email::text, full_name FROM users WHERE email = $1`, strings.ToLower(email)).Scan(&out.UserID, &out.Email, &out.Name); err != nil {
			if database.NotFound(err) {
				return nil, httpx.NotFound("account")
			}
			return nil, err
		}
		var err error
		// The person's own decisions, and those they made for businesses.
		if out.Records, err = database.Collect[PermissionRecord](tx.Query(ctx, recordSelect+` WHERE r.user_id = $1 ORDER BY r.seq DESC LIMIT 1000`, out.UserID)); err != nil {
			return nil, err
		}
		if out.Pending, err = PendingDocuments(ctx, tx, out.UserID); err != nil {
			return nil, err
		}
		if out.Requests, err = database.Collect[PrivacyRequest](tx.Query(ctx, requestSelect+` WHERE q.user_id = $1 ORDER BY q.received_at DESC`, out.UserID)); err != nil {
			return nil, err
		}
		return out, audit.Platform(ctx, tx, "consent.evidence", "user", out.UserID.String(), nil, nil)
	})
}

// ---- requests ------------------------------------------------------------------------------------

func (h *Handler) adminRequests(w http.ResponseWriter, r *http.Request) {
	status := web.QString(r, "status")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[PrivacyRequest], error) {
		rows, err := database.Collect[PrivacyRequest](tx.Query(ctx, requestSelect+`
			WHERE ($1 = '' OR ($1 = 'open' AND q.status IN ('received','in_progress')) OR q.status = $1)
			ORDER BY q.status IN ('completed','declined'), q.due_at`, status))
		return httpx.List[PrivacyRequest]{Data: rows}, err
	})
}

type RequestUpdate struct {
	Status      string  `json:"status"`
	AssignToMe  bool    `json:"assign_to_me"`
	ActionTaken *string `json:"action_taken"`
}

func (in *RequestUpdate) Validate() map[string]string {
	v := validate.V{}
	v.OneOf("status", in.Status, "received", "in_progress", "completed", "declined")
	if (in.Status == "completed" || in.Status == "declined") && (in.ActionTaken == nil || strings.TrimSpace(*in.ActionTaken) == "") {
		v.Add("action_taken", "record what was done, or why the request was declined")
	}
	return v.Result()
}

func (h *Handler) adminUpdateRequest(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in RequestUpdate) (*PrivacyRequest, error) {
		id, err := web.ID(r, "requestID")
		if err != nil {
			return nil, err
		}
		var biz *uuid.UUID
		tag, err := tx.Exec(ctx, `UPDATE privacy_requests SET status = $2, action_taken = coalesce($3, action_taken),
			assigned_to = CASE WHEN $4 THEN $5 ELSE assigned_to END,
			completed_at = CASE WHEN $2 IN ('completed','declined') THEN coalesce(completed_at, now()) ELSE NULL END
			WHERE id = $1`, id, in.Status, in.ActionTaken, in.AssignToMe, p.UserID)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, httpx.NotFound("request")
		}
		out, err := database.One[PrivacyRequest](tx.Query(ctx, requestSelect+` WHERE q.id = $1`, id))
		if err != nil {
			return nil, err
		}
		biz = out.BusinessID
		return &out, audit.Platform(ctx, tx, "privacy_request."+in.Status, "privacy_request", out.Reference, biz, map[string]any{"kind": out.Kind})
	})
}

// ---- incidents -----------------------------------------------------------------------------------

type Incident struct {
	ID                  uuid.UUID  `json:"id" db:"id"`
	Reference           string     `json:"reference" db:"reference"`
	Title               string     `json:"title" db:"title"`
	Description         string     `json:"description" db:"description"`
	Severity            string     `json:"severity" db:"severity"`
	Status              string     `json:"status" db:"status"`
	PersonalInformation bool       `json:"personal_information" db:"personal_information"`
	AffectedBusinesses  int        `json:"affected_businesses" db:"affected_businesses"`
	DetectedAt          time.Time  `json:"detected_at" db:"detected_at"`
	ContainedAt         *time.Time `json:"contained_at" db:"contained_at"`
	ResolvedAt          *time.Time `json:"resolved_at" db:"resolved_at"`
	RegulatorNotifiedAt *time.Time `json:"regulator_notified_at" db:"regulator_notified_at"`
	SubjectsNotifiedAt  *time.Time `json:"subjects_notified_at" db:"subjects_notified_at"`
	Actions             string     `json:"actions" db:"actions"`
	CreatedBy           string     `json:"created_by" db:"created_by"`
	CreatedAt           time.Time  `json:"created_at" db:"created_at"`
	UpdatedAt           time.Time  `json:"updated_at" db:"updated_at"`
	// NotificationDue: personal information was involved and the regulator or the people affected
	// have not been told. POPIA section 22 asks for notice as soon as reasonably possible.
	NotificationDue bool `json:"notification_due" db:"notification_due"`
}

const incidentSelect = `SELECT i.id, i.reference, i.title, i.description, i.severity, i.status, i.personal_information, i.affected_businesses, i.detected_at,
	i.contained_at, i.resolved_at, i.regulator_notified_at, i.subjects_notified_at, i.actions, u.full_name AS created_by, i.created_at, i.updated_at,
	(i.personal_information AND (i.regulator_notified_at IS NULL OR i.subjects_notified_at IS NULL)) AS notification_due
	FROM security_incidents i JOIN users u ON u.id = i.created_by`

func (h *Handler) adminIncidents(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Incident], error) {
		rows, err := database.Collect[Incident](tx.Query(ctx, incidentSelect+` ORDER BY i.status = 'closed', i.detected_at DESC`))
		return httpx.List[Incident]{Data: rows}, err
	})
}

type IncidentInput struct {
	Title               string     `json:"title"`
	Description         string     `json:"description"`
	Severity            string     `json:"severity"`
	Status              string     `json:"status"`
	PersonalInformation bool       `json:"personal_information"`
	AffectedBusinesses  int        `json:"affected_businesses"`
	DetectedAt          time.Time  `json:"detected_at"`
	ContainedAt         *time.Time `json:"contained_at"`
	ResolvedAt          *time.Time `json:"resolved_at"`
	RegulatorNotifiedAt *time.Time `json:"regulator_notified_at"`
	SubjectsNotifiedAt  *time.Time `json:"subjects_notified_at"`
	Actions             string     `json:"actions"`
}

func (in *IncidentInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("title", strings.TrimSpace(in.Title))
	v.Required("description", strings.TrimSpace(in.Description))
	v.OneOf("severity", in.Severity, "low", "medium", "high", "critical")
	if in.Status == "" {
		in.Status = "open"
	}
	v.OneOf("status", in.Status, "open", "contained", "resolved", "closed")
	if in.DetectedAt.IsZero() {
		v.Add("detected_at", "when was it detected?")
	}
	if in.AffectedBusinesses < 0 {
		v.Add("affected_businesses", "cannot be negative")
	}
	if in.Status == "closed" && in.PersonalInformation && (in.RegulatorNotifiedAt == nil || in.SubjectsNotifiedAt == nil) {
		v.Add("status", "an incident involving personal information is closed only once the regulator and the people affected have been told")
	}
	return v.Result()
}

func (h *Handler) adminCreateIncident(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in IncidentInput) (*Incident, error) {
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO security_incidents (title, description, severity, status, personal_information, affected_businesses, detected_at,
			contained_at, resolved_at, regulator_notified_at, subjects_notified_at, actions, created_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`, in.Title, in.Description, in.Severity, in.Status, in.PersonalInformation,
			in.AffectedBusinesses, in.DetectedAt, in.ContainedAt, in.ResolvedAt, in.RegulatorNotifiedAt, in.SubjectsNotifiedAt, in.Actions, p.UserID).Scan(&id); err != nil {
			return nil, err
		}
		out, err := database.One[Incident](tx.Query(ctx, incidentSelect+` WHERE i.id = $1`, id))
		if err != nil {
			return nil, err
		}
		return &out, audit.Platform(ctx, tx, "incident.open", "security_incident", out.Reference, nil, map[string]any{"severity": in.Severity})
	})
}

func (h *Handler) adminUpdateIncident(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in IncidentInput) (*Incident, error) {
		id, err := web.ID(r, "incidentID")
		if err != nil {
			return nil, err
		}
		tag, err := tx.Exec(ctx, `UPDATE security_incidents SET title = $2, description = $3, severity = $4, status = $5, personal_information = $6,
			affected_businesses = $7, detected_at = $8, contained_at = $9, resolved_at = $10, regulator_notified_at = $11, subjects_notified_at = $12, actions = $13
			WHERE id = $1`, id, in.Title, in.Description, in.Severity, in.Status, in.PersonalInformation, in.AffectedBusinesses, in.DetectedAt,
			in.ContainedAt, in.ResolvedAt, in.RegulatorNotifiedAt, in.SubjectsNotifiedAt, in.Actions)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, httpx.NotFound("incident")
		}
		out, err := database.One[Incident](tx.Query(ctx, incidentSelect+` WHERE i.id = $1`, id))
		if err != nil {
			return nil, err
		}
		return &out, audit.Platform(ctx, tx, "incident.update", "security_incident", out.Reference, nil, map[string]any{"status": in.Status})
	})
}

// ---- retention -----------------------------------------------------------------------------------

func (h *Handler) adminRetention(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[RetentionRule], error) {
		rows, err := retentionRules(ctx, tx)
		return httpx.List[RetentionRule]{Data: rows}, err
	})
}

type RetentionInput struct {
	Retention   string `json:"retention"`
	Basis       string `json:"basis"`
	EndOfPeriod string `json:"end_of_period"`
}

func (in *RetentionInput) Validate() map[string]string {
	v := validate.V{}
	for _, f := range []struct{ k, s string }{{"retention", in.Retention}, {"basis", in.Basis}, {"end_of_period", in.EndOfPeriod}} {
		v.Required(f.k, strings.TrimSpace(f.s))
	}
	return v.Result()
}

func (h *Handler) adminUpdateRetention(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in RetentionInput) (*RetentionRule, error) {
		id, err := web.ID(r, "ruleID")
		if err != nil {
			return nil, err
		}
		out, err := database.One[RetentionRule](tx.Query(ctx, `UPDATE retention_rules SET retention = $2, basis = $3, end_of_period = $4 WHERE id = $1
			RETURNING id, category, retention, basis, end_of_period, sort_order`, id, strings.TrimSpace(in.Retention), strings.TrimSpace(in.Basis), strings.TrimSpace(in.EndOfPeriod)))
		if err != nil {
			return nil, err
		}
		return &out, audit.Platform(ctx, tx, "retention.update", "retention_rule", out.Category, nil, in)
	})
}
