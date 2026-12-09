package privacy

import (
	"context"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/mailer"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct {
	db  *database.DB
	svc *Service
}

func NewService(db *database.DB, cfg config.Config, mail mailer.Mailer) *Service {
	return &Service{db: db, cfg: cfg, mail: mail, hooks: map[string][]func(context.Context, pgx.Tx) error{}}
}

func NewHandler(db *database.DB, svc *Service) *Handler { return &Handler{db: db, svc: svc} }

// PublicRoutes serve the legal documents to anyone, including people deciding whether to sign up.
func (h *Handler) PublicRoutes(r chi.Router) {
	r.Get("/legal", h.legal)
	r.Get("/legal/{documentType}", h.legalDocument)
	r.Get("/legal/{documentType}/versions/{version}", h.legalVersion)
}

// UserRoutes are a person's own permissions and requests, across every business.
func (h *Handler) UserRoutes(r chi.Router) {
	r.Get("/features", h.features)
	r.Get("/me/privacy", h.account)
	r.Get("/me/privacy/records", h.records)
	r.Post("/me/privacy/acknowledge", h.acknowledge)
	r.Put("/me/privacy/permissions/{purpose}", h.setAccountPermission)
	r.Post("/me/privacy/requests", h.createRequest)
}

// Routes are one business's permissions.
func (h *Handler) Routes(r chi.Router) {
	r.With(authz.Require(authz.DashboardView)).Get("/privacy", h.business)
	r.With(authz.Require(authz.PrivacyManage)).Put("/privacy/permissions/{purpose}", h.setBusinessPermission)
	r.Post("/privacy/requests", h.createBusinessRequest)
}

// AdminRoutes are the Information Officer's tools in the platform console.
func (h *Handler) AdminRoutes(r chi.Router) {
	r.Get("/governance/documents", h.adminDocuments)
	r.Post("/governance/documents", h.adminCreateDocument)
	r.Get("/governance/documents/{documentID}", h.adminDocument)
	r.Patch("/governance/documents/{documentID}", h.adminUpdateDocument)
	r.Post("/governance/documents/{documentID}/publish", h.adminPublish)
	r.Delete("/governance/documents/{documentID}", h.adminDeleteDocument)
	r.Get("/governance/purposes", h.adminPurposes)
	r.Patch("/governance/purposes/{purposeID}", h.adminUpdatePurpose)
	r.Get("/governance/consents", h.adminConsents)
	r.Get("/governance/requests", h.adminRequests)
	r.Patch("/governance/requests/{requestID}", h.adminUpdateRequest)
	r.Get("/governance/incidents", h.adminIncidents)
	r.Post("/governance/incidents", h.adminCreateIncident)
	r.Patch("/governance/incidents/{incidentID}", h.adminUpdateIncident)
	r.Get("/governance/retention", h.adminRetention)
	r.Patch("/governance/retention/{ruleID}", h.adminUpdateRetention)
}

// ---- legal documents ---------------------------------------------------------------------------

// LegalIndex lists the current version of every published document, without their text.
type LegalIndex struct {
	Documents []PolicyDocument `json:"documents"`
	// InformationOfficer is how to reach the Information Officer, empty when not configured.
	InformationOfficer string `json:"information_officer"`
}

func (s *Service) Legal(ctx context.Context) (*LegalIndex, error) {
	out := &LegalIndex{InformationOfficer: s.cfg.PrivacyEmail}
	err := s.db.Tx(ctx, database.Scope{}, func(tx pgx.Tx) error {
		var err error
		out.Documents, err = database.Collect[PolicyDocument](tx.Query(ctx, `SELECT `+docCols+` FROM legal_documents WHERE status = 'published'
			ORDER BY array_position($1::text[], document_type)`, DocumentTypes))
		for i := range out.Documents {
			out.Documents[i].Content = ""
		}
		return err
	})
	return out, err
}

func (h *Handler) legal(w http.ResponseWriter, r *http.Request) {
	out, err := h.svc.Legal(r.Context())
	httpx.Respond(w, r, 200, out, err)
}

// LegalDocument is one version with its text and the other versions people may have accepted.
type LegalDocument struct {
	PolicyDocument
	Versions []PolicyDocument `json:"versions"`
}

func (s *Service) LegalDocument(ctx context.Context, docType, version string) (*LegalDocument, error) {
	if !slices.Contains(DocumentTypes, docType) {
		return nil, httpx.NotFound("document")
	}
	out := &LegalDocument{}
	err := s.db.Tx(ctx, database.Scope{}, func(tx pgx.Tx) error {
		var err error
		if version == "" {
			out.PolicyDocument, err = database.One[PolicyDocument](tx.Query(ctx, `SELECT `+docCols+` FROM legal_documents WHERE document_type = $1 AND status = 'published'`, docType))
		} else {
			// Earlier versions stay readable: people keep access to what they accepted.
			out.PolicyDocument, err = database.One[PolicyDocument](tx.Query(ctx, `SELECT `+docCols+` FROM legal_documents WHERE document_type = $1 AND version = $2 AND status <> 'draft'`, docType, version))
		}
		if database.NotFound(err) {
			return httpx.NotFound("document")
		}
		if err != nil {
			return err
		}
		out.Versions, err = database.Collect[PolicyDocument](tx.Query(ctx, `SELECT id, document_type, version, title, summary, '' AS content, material, legal_reviewed, status,
			effective_at, published_at, created_at, updated_at FROM legal_documents WHERE document_type = $1 AND status <> 'draft' ORDER BY published_at DESC`, docType))
		return err
	})
	if err != nil {
		return nil, err
	}
	s.render(&out.PolicyDocument)
	return out, nil
}

func (h *Handler) legalDocument(w http.ResponseWriter, r *http.Request) {
	out, err := h.svc.LegalDocument(r.Context(), chi.URLParam(r, "documentType"), "")
	httpx.Respond(w, r, 200, out, err)
}

func (h *Handler) legalVersion(w http.ResponseWriter, r *http.Request) {
	out, err := h.svc.LegalDocument(r.Context(), chi.URLParam(r, "documentType"), chi.URLParam(r, "version"))
	httpx.Respond(w, r, 200, out, err)
}

// Features lists which held-back capabilities this deployment has turned on.
type Features struct {
	FundingMarketplace   bool `json:"funding_marketplace"`
	ThirdPartySharing    bool `json:"third_party_sharing"`
	ProviderIntegrations bool `json:"provider_integrations"`
}

func (h *Handler) features(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Features, error) {
		f := FeaturesOf(h.svc.cfg.Features)
		return &f, nil
	})
}

// FeaturesOf reads the held-back capabilities from the deployment's configuration.
func FeaturesOf(f config.Features) Features {
	return Features{FundingMarketplace: f.On(config.FundingMarketplace), ThirdPartySharing: f.On(config.ThirdPartySharing),
		ProviderIntegrations: f.On(config.ProviderIntegrations)}
}

// ---- a person's own permissions ------------------------------------------------------------------

// PurposeState is a purpose with where it stands for this person or business.
type PurposeState struct {
	Purpose
	// State: in_effect (a basis other than consent applies), granted, declined, withdrawn,
	// not_given, objected (legitimate interest objected to), acknowledged, superseded (a later
	// version needs acknowledging) or pending (never acknowledged).
	State           string     `json:"state" db:"-"`
	LastStatus      *string    `json:"last_status" db:"last_status"`
	DecidedAt       *time.Time `json:"decided_at" db:"decided_at"`
	DecidedBy       *string    `json:"decided_by" db:"decided_by"`
	DocumentVersion *string    `json:"document_version" db:"document_version"`
	Current         bool       `json:"-" db:"current"`
	// Changeable: the person may change it on the privacy page.
	Changeable bool `json:"changeable" db:"-"`
}

func (ps *PurposeState) derive() {
	st := ""
	if ps.LastStatus != nil {
		st = *ps.LastStatus
	}
	switch {
	case ps.Kind == "acknowledgement":
		switch {
		case st == Granted && ps.Current:
			ps.State = "acknowledged"
		case st == Granted:
			ps.State = "superseded"
		default:
			ps.State = "pending"
		}
	case ps.LawfulBasis == "consent":
		ps.State = st
		if st == "" {
			ps.State = "not_given"
		}
	case ps.LawfulBasis == "legitimate_interest" && st == Declined:
		ps.State = "objected"
	default:
		ps.State = "in_effect"
	}
	ps.Changeable = ps.Optional && ps.Kind == "processing"
}

func purposeStates(ctx context.Context, q database.Querier, scope string, userID uuid.UUID, businessID *uuid.UUID) ([]PurposeState, error) {
	rows, err := database.Collect[PurposeState](q.Query(ctx, `
		SELECT p.id, p.code, p.name, p.description, p.kind, p.lawful_basis, p.scope, p.optional, p.requires_document, p.basis_note, p.sort_order, p.active,
		       r.status AS last_status, r.recorded_at AS decided_at, u.full_name AS decided_by, d.version AS document_version,
		       (p.requires_document IS NULL OR p.kind <> 'acknowledgement' OR `+acknowledgedExpr("$2", "p.requires_document")+`) AS current
		FROM processing_purposes p
		LEFT JOIN LATERAL (SELECT r.status, r.recorded_at, r.document_id, r.user_id FROM permission_records r
		                   WHERE r.purpose_id = p.id AND (($3::uuid IS NULL AND r.user_id = $2 AND r.business_id IS NULL) OR r.business_id = $3)
		                   ORDER BY r.seq DESC LIMIT 1) r ON true
		LEFT JOIN legal_documents d ON d.id = r.document_id
		LEFT JOIN users u ON u.id = r.user_id
		WHERE p.scope = $1 AND p.active ORDER BY p.sort_order, p.code`, scope, userID, businessID))
	for i := range rows {
		rows[i].derive()
	}
	return rows, err
}

// AccountPrivacy is a person's privacy page: what applies to their account and what is waiting.
type AccountPrivacy struct {
	Purposes []PurposeState `json:"purposes"`
	// Pending are updated documents the person has not acknowledged. Processing that depends on
	// them waits until they do.
	Pending            []PolicyDocument `json:"pending"`
	Requests           []PrivacyRequest `json:"requests"`
	Retention          []RetentionRule  `json:"retention"`
	InformationOfficer string           `json:"information_officer"`
}

// PendingDocuments are the current documents a person must acknowledge and has not.
func PendingDocuments(ctx context.Context, q database.Querier, userID uuid.UUID) ([]PolicyDocument, error) {
	out := []PolicyDocument{}
	for _, t := range []string{DocTerms, DocPrivacyPolicy, DocFinancialDisclosure} {
		ok, err := Acknowledged(ctx, q, userID, t)
		if err != nil {
			return nil, err
		}
		if ok {
			continue
		}
		d, err := CurrentDocument(ctx, q, t)
		if err != nil {
			return nil, err
		}
		d.Content = ""
		out = append(out, *d)
	}
	return out, nil
}

func (h *Handler) account(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*AccountPrivacy, error) {
		out := &AccountPrivacy{InformationOfficer: h.svc.cfg.PrivacyEmail}
		var err error
		if out.Purposes, err = purposeStates(ctx, tx, "account", p.UserID, nil); err != nil {
			return nil, err
		}
		if out.Pending, err = PendingDocuments(ctx, tx, p.UserID); err != nil {
			return nil, err
		}
		if out.Requests, err = database.Collect[PrivacyRequest](tx.Query(ctx, requestSelect+` WHERE q.user_id = $1 ORDER BY q.received_at DESC`, p.UserID)); err != nil {
			return nil, err
		}
		out.Retention, err = retentionRules(ctx, tx)
		return out, err
	})
}

// PermissionRecord is one recorded decision: the evidence.
type PermissionRecord struct {
	ID               uuid.UUID  `json:"id" db:"id"`
	PurposeCode      string     `json:"purpose_code" db:"purpose_code"`
	PurposeName      string     `json:"purpose_name" db:"purpose_name"`
	BusinessID       *uuid.UUID `json:"business_id" db:"business_id"`
	BusinessName     *string    `json:"business_name" db:"business_name"`
	DocumentType     *string    `json:"document_type" db:"document_type"`
	DocumentVersion  *string    `json:"document_version" db:"document_version"`
	Status           string     `json:"status" db:"status"`
	CollectionMethod string     `json:"collection_method" db:"collection_method"`
	DecidedBy        string     `json:"decided_by" db:"decided_by"`
	DecidedByEmail   string     `json:"decided_by_email" db:"decided_by_email"`
	Note             *string    `json:"note" db:"note"`
	IP               *string    `json:"ip" db:"ip"`
	UserAgent        *string    `json:"user_agent" db:"user_agent"`
	RecordedAt       time.Time  `json:"recorded_at" db:"recorded_at"`
}

const recordSelect = `SELECT r.id, p.code AS purpose_code, p.name AS purpose_name, r.business_id, coalesce(b.trading_name, b.legal_name) AS business_name,
	d.document_type, d.version AS document_version, r.status, r.collection_method, u.full_name AS decided_by, u.email::text AS decided_by_email,
	r.note, r.ip, r.user_agent, r.recorded_at
	FROM permission_records r JOIN processing_purposes p ON p.id = r.purpose_id JOIN users u ON u.id = r.user_id
	LEFT JOIN legal_documents d ON d.id = r.document_id LEFT JOIN businesses b ON b.id = r.business_id`

func (h *Handler) records(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[PermissionRecord], error) {
		rows, err := database.Collect[PermissionRecord](tx.Query(ctx, recordSelect+` WHERE r.user_id = $1 AND r.business_id IS NULL ORDER BY r.seq DESC LIMIT 500`, p.UserID))
		return httpx.List[PermissionRecord]{Data: rows}, err
	})
}

type AcknowledgeInput struct {
	DocumentIDs []uuid.UUID `json:"document_ids"`
}

func (in *AcknowledgeInput) Validate() map[string]string {
	v := validate.V{}
	if len(in.DocumentIDs) == 0 {
		v.Add("document_ids", "choose the documents you have read")
	}
	return v.Result()
}

func (h *Handler) acknowledge(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in AcknowledgeInput) (*AccountPrivacy, error) {
		for _, id := range in.DocumentIDs {
			var docType string
			if err := tx.QueryRow(ctx, `SELECT document_type FROM legal_documents WHERE id = $1 AND status = 'published'`, id).Scan(&docType); err != nil {
				if database.NotFound(err) {
					return nil, httpx.Conflict("document_changed", "that version is no longer current; reload and read the current one")
				}
				return nil, err
			}
			purpose, ok := acknowledgedBy[docType]
			if !ok {
				return nil, httpx.Unprocessable("not_acknowledged_here", "this document is acknowledged where it applies")
			}
			if err := Record(ctx, tx, RecordInput{Purpose: purpose, UserID: p.UserID, DocumentID: &id, Status: Granted, Method: "policy_update", UserAgent: r.UserAgent()}); err != nil {
				return nil, err
			}
		}
		out := &AccountPrivacy{InformationOfficer: h.svc.cfg.PrivacyEmail}
		var err error
		if out.Purposes, err = purposeStates(ctx, tx, "account", p.UserID, nil); err != nil {
			return nil, err
		}
		if out.Pending, err = PendingDocuments(ctx, tx, p.UserID); err != nil {
			return nil, err
		}
		out.Requests, out.Retention = []PrivacyRequest{}, []RetentionRule{}
		return out, nil
	})
}

type PermissionInput struct {
	Granted bool `json:"granted"`
}

// decide records a change to an optional purpose. Withdrawing a consent records withdrawn;
// refusing one never given records declined; for legitimate interest, declining is an objection.
func (s *Service) decide(ctx context.Context, tx pgx.Tx, p *authz.Principal, code string, scope string, biz *uuid.UUID, granted bool, ua string) (*PurposeState, error) {
	pur, err := purposeByCode(ctx, tx, code)
	if err != nil {
		return nil, err
	}
	if pur.Scope != scope || !pur.Optional || pur.Kind != "processing" {
		return nil, httpx.Unprocessable("not_optional", "%s is not something that can be switched off here; see the Privacy Policy for how to object or ask for deletion", pur.Name)
	}
	if granted && (code == PurposeFundingInterest || code == PurposeFundingReview || code == PurposeThirdPartySharing) {
		return nil, httpx.Unprocessable("given_where_used", "%s is given where it applies, on the Funding page", pur.Name)
	}
	cur, err := Current(ctx, tx, code, p.UserID, biz)
	if err != nil {
		return nil, err
	}
	status := Granted
	if !granted {
		status = Declined
		if cur == Granted && pur.LawfulBasis == "consent" {
			status = Withdrawn
		}
	}
	if (cur == Granted) != granted || cur == "" {
		if err := Record(ctx, tx, RecordInput{Purpose: code, UserID: p.UserID, BusinessID: biz, Status: status, Method: "privacy_settings", UserAgent: ua}); err != nil {
			return nil, err
		}
		if biz != nil {
			if err := audit.Record(ctx, tx, "privacy.permission."+status, "purpose", code, map[string]string{"status": cur}, map[string]string{"status": status}); err != nil {
				return nil, err
			}
		}
		if !granted {
			if err := s.runHooks(ctx, tx, code); err != nil {
				return nil, err
			}
		}
	}
	states, err := purposeStates(ctx, tx, scope, p.UserID, biz)
	if err != nil {
		return nil, err
	}
	for i := range states {
		if states[i].Code == code {
			return &states[i], nil
		}
	}
	return nil, httpx.NotFound("purpose")
}

func (h *Handler) setAccountPermission(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in PermissionInput) (*PurposeState, error) {
		return h.svc.decide(ctx, tx, p, chi.URLParam(r, "purpose"), "account", nil, in.Granted, r.UserAgent())
	})
}

// ---- a business's permissions --------------------------------------------------------------------

// DataCategory is a kind of information the platform processes for a business, and why.
type DataCategory struct {
	Key      string   `json:"key"`
	Label    string   `json:"label"`
	Examples []string `json:"examples"`
	Purpose  string   `json:"purpose"`
}

// Categories are what the Privacy Policy lists, so the privacy page and the policy agree.
var Categories = []DataCategory{
	{"business", "Business information", []string{"Registered name", "Registration number", "Trading address", "Industry", "Owners and representatives", "Contact details"}, "To set up and run the business's workspace and label its reports."},
	{"financial", "Financial information", []string{"Revenue", "Invoices", "Expenses and purchases", "Imported bank transactions", "Receivables and payables", "Payroll entries", "Forecasts", "Tax records", "Liabilities"}, "To keep the books and produce the reports, forecasts and assessments the business asks for."},
	{"operational", "Operational information", []string{"Customers", "Suppliers", "Employees", "Inventory", "Sales activity", "Payment patterns"}, "To run the management features of the platform."},
	{"technical", "Technical information", []string{"IP addresses", "Sign-in history", "Device and browser", "Audit logs", "Security events"}, "To keep accounts secure and show who changed what."},
}

// BusinessPrivacy is the business half of the privacy page.
type BusinessPrivacy struct {
	Purposes   []PurposeState  `json:"purposes"`
	Categories []DataCategory  `json:"categories"`
	Retention  []RetentionRule `json:"retention"`
	CanManage  bool            `json:"can_manage"`
}

func (h *Handler) business(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*BusinessPrivacy, error) {
		out := &BusinessPrivacy{Categories: Categories, CanManage: p.Can(authz.PrivacyManage)}
		var err error
		if out.Purposes, err = purposeStates(ctx, tx, "business", p.UserID, &p.BusinessID); err != nil {
			return nil, err
		}
		out.Retention, err = retentionRules(ctx, tx)
		return out, err
	})
}

func (h *Handler) setBusinessPermission(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in PermissionInput) (*PurposeState, error) {
		return h.svc.decide(ctx, tx, p, chi.URLParam(r, "purpose"), "business", &p.BusinessID, in.Granted, r.UserAgent())
	})
}

// ---- privacy requests -----------------------------------------------------------------------------

type PrivacyRequest struct {
	ID           uuid.UUID  `json:"id" db:"id"`
	Reference    string     `json:"reference" db:"reference"`
	UserID       uuid.UUID  `json:"user_id" db:"user_id"`
	UserName     string     `json:"user_name" db:"user_name"`
	UserEmail    string     `json:"user_email" db:"user_email"`
	BusinessID   *uuid.UUID `json:"business_id" db:"business_id"`
	BusinessName *string    `json:"business_name" db:"business_name"`
	Kind         string     `json:"kind" db:"kind"`
	Detail       string     `json:"detail" db:"detail"`
	Status       string     `json:"status" db:"status"`
	AssignedTo   *string    `json:"assigned_to" db:"assigned_to"`
	ActionTaken  *string    `json:"action_taken" db:"action_taken"`
	ReceivedAt   time.Time  `json:"received_at" db:"received_at"`
	DueAt        time.Time  `json:"due_at" db:"due_at"`
	CompletedAt  *time.Time `json:"completed_at" db:"completed_at"`
	Overdue      bool       `json:"overdue" db:"overdue"`
}

const requestSelect = `SELECT q.id, q.reference, q.user_id, u.full_name AS user_name, u.email::text AS user_email, q.business_id,
	coalesce(b.trading_name, b.legal_name) AS business_name, q.kind, q.detail, q.status, a.full_name AS assigned_to, q.action_taken,
	q.received_at, q.due_at, q.completed_at, (q.status IN ('received','in_progress') AND q.due_at < now()) AS overdue
	FROM privacy_requests q JOIN users u ON u.id = q.user_id LEFT JOIN users a ON a.id = q.assigned_to LEFT JOIN businesses b ON b.id = q.business_id`

var requestKinds = []string{"access", "correction", "objection", "deletion", "withdrawal", "complaint", "other"}

type PrivacyRequestInput struct {
	Kind   string `json:"kind"`
	Detail string `json:"detail"`
}

func (in *PrivacyRequestInput) Validate() map[string]string {
	in.Detail = strings.TrimSpace(in.Detail)
	v := validate.V{}
	v.OneOf("kind", in.Kind, requestKinds...)
	if len(in.Detail) < 10 {
		v.Add("detail", "say what you are asking for, in a sentence or two")
	}
	v.MaxLen("detail", in.Detail, 4000)
	return v.Result()
}

var kindLabels = map[string]string{"access": "Access to information", "correction": "Correction", "objection": "Objection",
	"deletion": "Deletion", "withdrawal": "Withdrawal of consent", "complaint": "Complaint", "other": "Privacy request"}

// CreateRequest files a data subject request and confirms it by email after it is saved.
func (s *Service) CreateRequest(ctx context.Context, in PrivacyRequestInput) (*PrivacyRequest, error) {
	p, err := principal(ctx)
	if err != nil {
		return nil, err
	}
	var biz *uuid.UUID
	if p.BusinessID != uuid.Nil {
		biz = &p.BusinessID
	}
	var out PrivacyRequest
	err = s.db.Tx(ctx, p.Scope(), func(tx pgx.Tx) error {
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO privacy_requests (user_id, business_id, kind, detail) VALUES ($1,$2,$3,$4) RETURNING id`,
			p.UserID, biz, in.Kind, in.Detail).Scan(&id); err != nil {
			return err
		}
		if biz != nil {
			if err := audit.Record(ctx, tx, "privacy.request", "privacy_request", id.String(), nil, map[string]string{"kind": in.Kind}); err != nil {
				return err
			}
		}
		out, err = database.One[PrivacyRequest](tx.Query(ctx, requestSelect+` WHERE q.id = $1`, id))
		return err
	})
	if err != nil {
		return nil, err
	}
	e := mailer.Email{Site: s.cfg.PublicURL, Footer: "Sent to " + out.UserEmail + " because you made a privacy request."}
	e.Eyebrow = "Privacy request " + out.Reference
	e.Title = "We received your request"
	e.Lead = []string{"Hello " + out.UserName + ", we received your request and will respond by " + out.DueAt.In(sast).Format("2 January 2006") + "."}
	e.Panels = []mailer.Panel{{Rows: []mailer.Row{{Label: "Reference", Value: out.Reference, Mono: true}, {Label: "Request", Value: kindLabels[out.Kind]}}}}
	s.send(ctx, e.Message(out.UserEmail, "Privacy request "+out.Reference+" received"))
	if to := s.cfg.PrivacyEmail; to != "" {
		n := mailer.Email{Site: s.cfg.PublicURL, Footer: "Sent to " + to + ", the Information Officer's address for Mind your Business."}
		n.Eyebrow = "Information Officer"
		n.Title = "New privacy request"
		n.Lead = []string{"A " + strings.ToLower(kindLabels[out.Kind]) + " request is due by " + out.DueAt.In(sast).Format("2 January 2006") + "."}
		n.Button = &mailer.Button{Label: "Open privacy requests", URL: s.cfg.PublicURL + "/admin/governance/requests"}
		s.send(ctx, n.Message(to, "Privacy request "+out.Reference+" to answer"))
	}
	return &out, nil
}

func (h *Handler) createRequest(w http.ResponseWriter, r *http.Request) {
	var in PrivacyRequestInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	out, err := h.svc.CreateRequest(r.Context(), in)
	httpx.Respond(w, r, 201, out, err)
}

func (h *Handler) createBusinessRequest(w http.ResponseWriter, r *http.Request) {
	h.createRequest(w, r)
}

// ---- retention ------------------------------------------------------------------------------------

type RetentionRule struct {
	ID          uuid.UUID `json:"id" db:"id"`
	Category    string    `json:"category" db:"category"`
	Retention   string    `json:"retention" db:"retention"`
	Basis       string    `json:"basis" db:"basis"`
	EndOfPeriod string    `json:"end_of_period" db:"end_of_period"`
	SortOrder   int       `json:"sort_order" db:"sort_order"`
}

func retentionRules(ctx context.Context, q database.Querier) ([]RetentionRule, error) {
	return database.Collect[RetentionRule](q.Query(ctx, `SELECT id, category, retention, basis, end_of_period, sort_order FROM retention_rules ORDER BY sort_order, category`))
}

// ---- email -----------------------------------------------------------------------------------------

var sast = time.FixedZone("SAST", 2*3600)

func (s *Service) send(ctx context.Context, m mailer.Message) {
	if err := s.mail.Send(ctx, m); err != nil {
		slog.WarnContext(ctx, "privacy email", "subject", m.Subject, "err", err)
	}
}
