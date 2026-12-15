// Package privacy keeps the evidence that information is processed lawfully: versioned legal
// documents, the purposes information is processed for and their lawful basis, every permission a
// person grants, declines or withdraws, and data subject requests (ADR 0016).
//
// Permission records are append-only. The current state of a purpose is its latest record, so a
// change of mind never overwrites the decision before it. Other packages ask this one before
// processing that needs a permission: Require refuses unless the latest record grants it and the
// document it depends on has been acknowledged in its current version.
package privacy

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/mailer"
)

// Document types, as legal_documents.document_type.
const (
	DocTerms               = "terms"
	DocPrivacyPolicy       = "privacy_policy"
	DocProcessingNotice    = "data_processing_notice"
	DocFinancialDisclosure = "financial_intelligence_disclosure"
	DocSharingNotice       = "third_party_sharing_notice"
	DocFundingAuthority    = "funding_application_authorisation"
	DocRetention           = "data_retention_policy"
)

// DocumentTypes in display order.
var DocumentTypes = []string{DocTerms, DocPrivacyPolicy, DocProcessingNotice, DocFinancialDisclosure, DocSharingNotice, DocFundingAuthority, DocRetention}

// Purpose codes other packages refer to.
const (
	PurposeTerms             = "terms_acceptance"
	PurposePrivacyNotice     = "privacy_notice"
	PurposeFutureServices    = "future_services_disclosure"
	PurposeMarketing         = "marketing"
	PurposeFundingUpdates    = "funding_updates"
	PurposeFundingInterest   = "funding_interest"
	PurposeFundingReview     = "funding_review"
	PurposeThirdPartySharing = "third_party_disclosure"
)

// acknowledgedBy maps a document to the account purpose that records its acknowledgement.
// Documents not listed are acknowledged where they are shown (an authorisation records the
// version of the notice its author read).
var acknowledgedBy = map[string]string{DocTerms: PurposeTerms, DocPrivacyPolicy: PurposePrivacyNotice, DocFinancialDisclosure: PurposeFutureServices}

// Record statuses.
const (
	Granted    = "granted"
	Declined   = "declined"
	Withdrawn  = "withdrawn"
	Expired    = "expired"
	Superseded = "superseded"
)

// Service holds what the privacy routes and the notice job need.
type Service struct {
	db   *database.DB
	cfg  config.Config
	mail mailer.Mailer
	// hooks run in the same transaction when a business permission stops being granted, so the
	// processing that relied on it stops at once (the funding package erases its summaries).
	hooks map[string][]func(ctx context.Context, tx pgx.Tx) error
}

// OnWithdraw registers fn to run when a business purpose is withdrawn or declined.
func (s *Service) OnWithdraw(purpose string, fn func(ctx context.Context, tx pgx.Tx) error) {
	s.hooks[purpose] = append(s.hooks[purpose], fn)
}

func (s *Service) runHooks(ctx context.Context, tx pgx.Tx, purpose string) error {
	for _, fn := range s.hooks[purpose] {
		if err := fn(ctx, tx); err != nil {
			return err
		}
	}
	return nil
}

// Purpose is a reason information is processed and its lawful basis.
type Purpose struct {
	ID               uuid.UUID `json:"id" db:"id"`
	Code             string    `json:"code" db:"code"`
	Name             string    `json:"name" db:"name"`
	Description      string    `json:"description" db:"description"`
	Kind             string    `json:"kind" db:"kind"`                 // acknowledgement | processing
	LawfulBasis      string    `json:"lawful_basis" db:"lawful_basis"` // consent | contract | legal_obligation | legitimate_interest | acknowledgement
	Scope            string    `json:"scope" db:"scope"`               // account | business
	Optional         bool      `json:"optional" db:"optional"`
	RequiresDocument *string   `json:"requires_document" db:"requires_document"`
	BasisNote        string    `json:"basis_note" db:"basis_note"`
	SortOrder        int       `json:"sort_order" db:"sort_order"`
	Active           bool      `json:"active" db:"active"`
}

const purposeCols = `id, code, name, description, kind, lawful_basis, scope, optional, requires_document, basis_note, sort_order, active`

func purposeByCode(ctx context.Context, q database.Querier, code string) (*Purpose, error) {
	p, err := database.One[Purpose](q.Query(ctx, `SELECT `+purposeCols+` FROM processing_purposes WHERE code = $1`, code))
	if database.NotFound(err) {
		return nil, httpx.NotFound("purpose")
	}
	return &p, err
}

// PolicyDocument is a version of a legal document.
type PolicyDocument struct {
	ID            uuid.UUID  `json:"id" db:"id"`
	DocumentType  string     `json:"document_type" db:"document_type"`
	Version       string     `json:"version" db:"version"`
	Title         string     `json:"title" db:"title"`
	Summary       string     `json:"summary" db:"summary"`
	Content       string     `json:"content,omitempty" db:"content"`
	Material      bool       `json:"material" db:"material"`
	LegalReviewed bool       `json:"legal_reviewed" db:"legal_reviewed"`
	Status        string     `json:"status" db:"status"`
	EffectiveAt   *time.Time `json:"effective_at" db:"effective_at"`
	PublishedAt   *time.Time `json:"published_at" db:"published_at"`
	CreatedAt     time.Time  `json:"created_at" db:"created_at"`
	UpdatedAt     time.Time  `json:"updated_at" db:"updated_at"`
}

const docCols = `id, document_type, version, title, summary, content, material, legal_reviewed, status, effective_at, published_at, created_at, updated_at`

// render fills in the operator's details. Nothing is invented: an address that is not configured
// is described, not made up.
func (s *Service) render(d *PolicyDocument) {
	email := s.cfg.PrivacyEmail
	if email == "" {
		email = "our Information Officer through Settings, Privacy and data permissions"
	}
	r := strings.NewReplacer("{{operator}}", s.cfg.Billing.SellerName, "{{privacy_email}}", email, "{{site}}", s.cfg.PublicURL)
	d.Content = strings.TrimSpace(r.Replace(d.Content))
}

// CurrentDocument is the published version of a document type.
func CurrentDocument(ctx context.Context, q database.Querier, docType string) (*PolicyDocument, error) {
	d, err := database.One[PolicyDocument](q.Query(ctx, `SELECT `+docCols+` FROM legal_documents WHERE document_type = $1 AND status = 'published'`, docType))
	if database.NotFound(err) {
		return nil, httpx.E(http.StatusServiceUnavailable, "document_unavailable", "the %s is not published yet", strings.ReplaceAll(docType, "_", " "))
	}
	return &d, err
}

// acknowledgedExpr is true when the user (userExpr) has acknowledged the document type (typeExpr)
// in a version that no material later version has replaced.
func acknowledgedExpr(userExpr, typeExpr string) string {
	return `EXISTS (
	SELECT 1 FROM permission_records ar
	JOIN legal_documents ad ON ad.id = ar.document_id
	WHERE ar.user_id = ` + userExpr + ` AND ar.business_id IS NULL AND ad.document_type = ` + typeExpr + ` AND ar.status = 'granted'
	  AND ad.published_at >= coalesce((SELECT max(m.published_at) FROM legal_documents m
	                                   WHERE m.document_type = ` + typeExpr + ` AND m.material AND m.status <> 'draft'), '-infinity'))`
}

// Acknowledged reports whether a person has acknowledged the version of a document that applies.
func Acknowledged(ctx context.Context, q database.Querier, userID uuid.UUID, docType string) (bool, error) {
	var ok bool
	err := q.QueryRow(ctx, `SELECT `+acknowledgedExpr("$1", "$2"), userID, docType).Scan(&ok)
	return ok, err
}

// RecordInput is one decision to record.
type RecordInput struct {
	Purpose    string
	UserID     uuid.UUID
	BusinessID *uuid.UUID // set for business purposes
	DocumentID *uuid.UUID // the version of the required document the person was shown
	Status     string
	Method     string
	Note       string
	UserAgent  string
}

// Record appends a permission record. Granting a purpose that depends on a document needs that
// document acknowledged in its current version, or (for documents shown at the point of
// decision) the current version's id passed as DocumentID.
func Record(ctx context.Context, tx pgx.Tx, in RecordInput) error {
	p, err := purposeByCode(ctx, tx, in.Purpose)
	if err != nil {
		return err
	}
	if !p.Active && in.Status == Granted {
		return httpx.Conflict("purpose_inactive", "%s is not offered at the moment", p.Name)
	}
	if (p.Scope == "business") != (in.BusinessID != nil) {
		return httpx.E(http.StatusInternalServerError, "purpose_scope", "%s is a %s purpose", p.Code, p.Scope)
	}
	doc := in.DocumentID
	if p.RequiresDocument != nil && in.Status == Granted {
		cur, err := CurrentDocument(ctx, tx, *p.RequiresDocument)
		if err != nil {
			return err
		}
		if _, viaAccount := acknowledgedBy[*p.RequiresDocument]; viaAccount && p.Kind != "acknowledgement" {
			ok, err := Acknowledged(ctx, tx, in.UserID, *p.RequiresDocument)
			if err != nil {
				return err
			}
			if !ok {
				return AcknowledgementRequired(cur)
			}
		} else if doc != nil && *doc != cur.ID {
			return httpx.Conflict("document_changed", "the %s has been updated since you opened it; read the new version and try again", strings.ToLower(cur.Title))
		}
		if doc == nil {
			doc = &cur.ID
		}
	}
	_, err = tx.Exec(ctx, `INSERT INTO permission_records (user_id, business_id, purpose_id, document_id, status, collection_method, note, ip, user_agent)
		VALUES ($1,$2,$3,$4,$5,$6,nullif($7,''),nullif($8,''),nullif($9,''))`,
		in.UserID, in.BusinessID, p.ID, doc, in.Status, in.Method, in.Note, httpx.ClientIP(ctx), truncate(in.UserAgent, 300))
	return err
}

// AcknowledgementRequired is the error for processing that waits on an updated document.
func AcknowledgementRequired(d *PolicyDocument) error {
	return &httpx.Error{Status: http.StatusConflict, Code: "acknowledgement_required",
		Message: "please read and acknowledge the updated " + d.Title + " (version " + d.Version + ") first",
		Fields:  map[string]string{"document_type": d.DocumentType, "document_id": d.ID.String()}}
}

// Current is the latest decision on a purpose: for an account purpose, the person's; for a
// business purpose, the business's. Empty when nothing has been recorded.
func Current(ctx context.Context, q database.Querier, purpose string, userID uuid.UUID, businessID *uuid.UUID) (string, error) {
	var status string
	var err error
	if businessID == nil {
		err = q.QueryRow(ctx, `SELECT r.status FROM permission_records r JOIN processing_purposes p ON p.id = r.purpose_id
			WHERE p.code = $1 AND r.user_id = $2 AND r.business_id IS NULL ORDER BY r.seq DESC LIMIT 1`, purpose, userID).Scan(&status)
	} else {
		err = q.QueryRow(ctx, `SELECT r.status FROM permission_records r JOIN processing_purposes p ON p.id = r.purpose_id
			WHERE p.code = $1 AND r.business_id = $2 ORDER BY r.seq DESC LIMIT 1`, purpose, *businessID).Scan(&status)
	}
	if database.NotFound(err) {
		return "", nil
	}
	return status, err
}

// Require refuses unless the latest decision on a consent purpose grants it and any document
// it depends on is acknowledged in its current version. Backend processing calls this; a ticked
// box in the browser is never enough.
func Require(ctx context.Context, q database.Querier, purpose string, userID uuid.UUID, businessID *uuid.UUID) error {
	p, err := purposeByCode(ctx, q, purpose)
	if err != nil {
		return err
	}
	if !p.Active {
		return httpx.E(http.StatusForbidden, "permission_required", "%s is not offered at the moment", p.Name)
	}
	if p.LawfulBasis == "consent" {
		st, err := Current(ctx, q, purpose, userID, businessID)
		if err != nil {
			return err
		}
		if st != Granted {
			return httpx.E(http.StatusForbidden, "permission_required", "this needs permission for %q, which is not granted", p.Name)
		}
	}
	if p.RequiresDocument != nil {
		if _, viaAccount := acknowledgedBy[*p.RequiresDocument]; viaAccount {
			ok, err := Acknowledged(ctx, q, userID, *p.RequiresDocument)
			if err != nil {
				return err
			}
			if !ok {
				cur, err := CurrentDocument(ctx, q, *p.RequiresDocument)
				if err != nil {
					return err
				}
				return AcknowledgementRequired(cur)
			}
		}
	}
	return nil
}

// RecordRegistration records what a new account accepted and chose, in the registration
// transaction. documentIDs are the versions the form showed; empty means the current ones.
func RecordRegistration(ctx context.Context, tx pgx.Tx, userID uuid.UUID, documentIDs []uuid.UUID, marketing bool, ua string) error {
	if err := database.ApplyScope(ctx, tx, database.Scope{UserID: userID}); err != nil {
		return err
	}
	shown := map[uuid.UUID]bool{}
	for _, id := range documentIDs {
		shown[id] = true
	}
	for _, docType := range []string{DocTerms, DocPrivacyPolicy, DocFinancialDisclosure} {
		cur, err := CurrentDocument(ctx, tx, docType)
		if err != nil {
			return err
		}
		if len(shown) > 0 && !shown[cur.ID] {
			return httpx.Conflict("document_changed", "the %s has been updated since you opened the page; reload it and try again", strings.ToLower(cur.Title))
		}
		if err := Record(ctx, tx, RecordInput{Purpose: acknowledgedBy[docType], UserID: userID, DocumentID: &cur.ID, Status: Granted,
			Method: "registration", UserAgent: ua}); err != nil {
			return err
		}
	}
	status := Declined
	if marketing {
		status = Granted
	}
	return Record(ctx, tx, RecordInput{Purpose: PurposeMarketing, UserID: userID, Status: status, Method: "registration", UserAgent: ua})
}

func truncate(s string, n int) string {
	if len(s) > n {
		return s[:n]
	}
	return s
}

// principal is the caller, or an error for an unauthenticated request.
func principal(ctx context.Context) (*authz.Principal, error) {
	p := authz.From(ctx)
	if p == nil {
		return nil, httpx.Unauthorized
	}
	return p, nil
}
