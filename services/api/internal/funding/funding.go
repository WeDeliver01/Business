// Package funding is the Funding Opportunities area (ADR 0017): a business registers interest in
// funding, the platform's funding team follows up, and, once released, a business can authorise
// sharing named information with one named funder.
//
// An expression of interest is not a credit application and is never sent to a funder. Nothing
// leaves the platform except through the disclosure gate in sharing.go, which is off until the
// third_party_sharing feature is turned on for a deployment.
package funding

import (
	"context"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/intelligence"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/mailer"
	"github.com/wedeliver01/business-os/services/api/internal/platform/notify"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
	"github.com/wedeliver01/business-os/services/api/internal/privacy"
)

// Interest statuses.
const (
	Submitted             = "submitted"
	UnderReview           = "under_review"
	AwaitingInformation   = "awaiting_information"
	OpportunityIdentified = "opportunity_identified"
	ApplicationAvailable  = "application_available"
	ApplicationSubmitted  = "application_submitted"
	Closed                = "closed"
	WithdrawnStatus       = "withdrawn"
)

// Statuses in order, with what each means to the business.
var Statuses = []string{Submitted, UnderReview, AwaitingInformation, OpportunityIdentified, ApplicationAvailable, ApplicationSubmitted, Closed, WithdrawnStatus}

var statusLabels = map[string]string{
	Submitted: "Submitted", UnderReview: "Under review", AwaitingInformation: "Awaiting information",
	OpportunityIdentified: "Opportunity identified", ApplicationAvailable: "Application available",
	ApplicationSubmitted: "Application submitted", Closed: "Closed", WithdrawnStatus: "Withdrawn",
}

var (
	FundingTypes = []string{"business_loan", "asset_finance", "invoice_finance", "purchase_order_finance", "equity_investment", "not_sure"}
	Purposes     = []string{"working_capital", "equipment", "inventory", "expansion", "operational_expenses", "property", "invoice_financing", "other"}
	Timeframes   = []string{"within_1_month", "1_to_3_months", "3_to_6_months", "6_to_12_months", "exploring"}
)

// Service holds what the funding routes need.
type Service struct {
	db   *database.DB
	cfg  config.Config
	mail mailer.Mailer
	priv *privacy.Service
	// integrations are provider connectors for mode B; none is registered in this release.
	integrations map[uuid.UUID]Integration
}

// NewService builds the service and registers what happens when a business withdraws a
// funding permission, so the processing that relied on it stops in the same transaction.
func NewService(db *database.DB, cfg config.Config, mail mailer.Mailer, priv *privacy.Service) *Service {
	s := &Service{db: db, cfg: cfg, mail: mail, priv: priv, integrations: map[uuid.UUID]Integration{}}
	priv.OnWithdraw(privacy.PurposeFundingReview, func(ctx context.Context, tx pgx.Tx) error {
		return eraseSummaries(ctx, tx, "Permission to review the financial summary was withdrawn; the summary was deleted.")
	})
	priv.OnWithdraw(privacy.PurposeFundingInterest, func(ctx context.Context, tx pgx.Tx) error {
		p := authz.From(ctx)
		_, err := withdrawOpen(ctx, tx, p, "Permission to keep the funding interest was withdrawn.")
		return err
	})
	priv.OnWithdraw(privacy.PurposeThirdPartySharing, func(ctx context.Context, tx pgx.Tx) error {
		p := authz.From(ctx)
		_, err := tx.Exec(ctx, `UPDATE data_sharing_authorisations SET status = 'withdrawn', withdrawn_at = now(), withdrawn_by = $1 WHERE status = 'active'`, p.UserID)
		return err
	})
	return s
}

// Interest is an expression of interest in funding.
type Interest struct {
	ID                    uuid.UUID  `json:"id" db:"id"`
	Reference             string     `json:"reference" db:"reference"`
	RequestedAmountCents  int64      `json:"requested_amount_cents" db:"requested_amount_cents"`
	FundingType           string     `json:"funding_type" db:"funding_type"`
	FundingPurpose        string     `json:"funding_purpose" db:"funding_purpose"`
	DesiredTimeframe      string     `json:"desired_timeframe" db:"desired_timeframe"`
	PreferredTermMonths   *int       `json:"preferred_term_months" db:"preferred_term_months"`
	AdditionalInformation *string    `json:"additional_information" db:"additional_information"`
	Industry              *string    `json:"industry" db:"industry"`
	ContactName           string     `json:"contact_name" db:"contact_name"`
	ContactEmail          string     `json:"contact_email" db:"contact_email"`
	ContactPhone          *string    `json:"contact_phone" db:"contact_phone"`
	Status                string     `json:"status" db:"status"`
	StatusLabel           string     `json:"status_label" db:"-"`
	ReviewPermission      bool       `json:"review_permission" db:"review_permission"`
	SnapshotAt            *time.Time `json:"summary_taken_at" db:"snapshot_at"`
	SubmittedBy           string     `json:"submitted_by" db:"submitted_by"`
	WithdrawnAt           *time.Time `json:"withdrawn_at" db:"withdrawn_at"`
	CreatedAt             time.Time  `json:"created_at" db:"created_at"`
	UpdatedAt             time.Time  `json:"updated_at" db:"updated_at"`
	Editable              bool       `json:"editable" db:"-"`
	Events                []Event    `json:"events,omitempty" db:"-"`
}

func (i *Interest) derive() {
	i.StatusLabel = statusLabels[i.Status]
	i.Editable = i.Status == Submitted || i.Status == AwaitingInformation
}

// Event is one step in an interest's history.
type Event struct {
	Status      string    `json:"status" db:"status"`
	StatusLabel string    `json:"status_label" db:"-"`
	Note        *string   `json:"note" db:"note"`
	ActorKind   string    `json:"actor_kind" db:"actor_kind"`
	ActorName   *string   `json:"actor_name" db:"actor_name"`
	CreatedAt   time.Time `json:"created_at" db:"created_at"`
}

const interestCols = `i.id, i.reference, i.requested_amount_cents, i.funding_type, i.funding_purpose, i.desired_timeframe, i.preferred_term_months,
	i.additional_information, i.industry, i.contact_name, i.contact_email, i.contact_phone, i.status, i.review_permission, i.snapshot_at,
	u.full_name AS submitted_by, i.withdrawn_at, i.created_at, i.updated_at
	FROM funding_interests i JOIN users u ON u.id = i.submitted_by`

func interestByID(ctx context.Context, q database.Querier, id uuid.UUID) (*Interest, error) {
	in, err := database.One[Interest](q.Query(ctx, `SELECT `+interestCols+` WHERE i.id = $1`, id))
	if err != nil {
		return nil, err
	}
	in.derive()
	in.Events, err = events(ctx, q, id, false)
	return &in, err
}

func events(ctx context.Context, q database.Querier, id uuid.UUID, console bool) ([]Event, error) {
	// The business sees who at the business acted and that the funding team acted, not which
	// member of the team.
	name := `CASE WHEN e.actor_kind = 'business' THEN u.full_name ELSE 'Mind your Business funding team' END`
	if console {
		name = `u.full_name`
	}
	rows, err := database.Collect[Event](q.Query(ctx, `SELECT e.status, e.note, e.actor_kind, `+name+` AS actor_name, e.created_at
		FROM funding_interest_events e LEFT JOIN users u ON u.id = e.actor_user_id WHERE e.interest_id = $1 ORDER BY e.id`, id))
	for i := range rows {
		rows[i].StatusLabel = statusLabels[rows[i].Status]
	}
	return rows, err
}

func addEvent(ctx context.Context, tx pgx.Tx, biz, id uuid.UUID, status, note string, actor *uuid.UUID, kind string) error {
	_, err := tx.Exec(ctx, `INSERT INTO funding_interest_events (business_id, interest_id, status, note, actor_user_id, actor_kind)
		VALUES ($1,$2,$3,nullif($4,''),$5,$6)`, biz, id, status, note, actor, kind)
	return err
}

// ReviewSummary is what the funding team may read with the business's permission: the health
// assessment's result without the monthly figures behind it.
type ReviewSummary struct {
	AsOf                web.Date                 `json:"as_of"`
	ModelVersion        int                      `json:"model_version"`
	CalculationVersion  string                   `json:"calculation_version"`
	Score               *int                     `json:"score"`
	Classification      string                   `json:"classification"`
	ClassificationLabel string                   `json:"classification_label"`
	Coverage            int                      `json:"coverage"`
	Categories          []SummaryCategory        `json:"categories"`
	Readiness           SummaryReadiness         `json:"readiness"`
	DataQuality         intelligence.DataQuality `json:"data_quality"`
	Disclaimer          string                   `json:"disclaimer"`
	TakenAt             time.Time                `json:"taken_at"`
}

type SummaryCategory struct {
	Key      string `json:"key"`
	Label    string `json:"label"`
	Score    *int   `json:"score"`
	Evidence string `json:"evidence"`
}

type SummaryReadiness struct {
	Complete int    `json:"complete"`
	Total    int    `json:"total"`
	Summary  string `json:"summary"`
}

func takeSummary(ctx context.Context, q database.Querier) (*ReviewSummary, error) {
	today := web.Today()
	h, err := intelligence.Health(ctx, q, today)
	if err != nil {
		return nil, err
	}
	r, err := intelligence.Readiness(ctx, q, today)
	if err != nil {
		return nil, err
	}
	s := &ReviewSummary{AsOf: h.AsOf, ModelVersion: h.ModelVersion, CalculationVersion: h.CalculationVersion, Score: h.Score,
		Classification: h.Classification, ClassificationLabel: h.ClassificationLabel, Coverage: h.Coverage, DataQuality: h.DataQuality,
		Readiness: SummaryReadiness{Complete: r.Complete, Total: r.Total, Summary: r.Summary}, Disclaimer: h.Disclaimer, TakenAt: time.Now().UTC()}
	for _, c := range h.Categories {
		s.Categories = append(s.Categories, SummaryCategory{Key: c.Key, Label: c.Label, Score: c.Score, Evidence: c.Evidence})
	}
	return s, nil
}

// eraseSummaries deletes every financial summary the funding team could read, at once.
func eraseSummaries(ctx context.Context, tx pgx.Tx, note string) error {
	rows, err := tx.Query(ctx, `UPDATE funding_interests SET review_permission = false, health_snapshot = NULL, snapshot_at = NULL
		WHERE review_permission RETURNING id, business_id, status`)
	if err != nil {
		return err
	}
	type changed struct {
		id, biz uuid.UUID
		status  string
	}
	var all []changed
	for rows.Next() {
		var c changed
		if err := rows.Scan(&c.id, &c.biz, &c.status); err != nil {
			rows.Close()
			return err
		}
		all = append(all, c)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	p := authz.From(ctx)
	for _, c := range all {
		if err := addEvent(ctx, tx, c.biz, c.id, c.status, note, &p.UserID, "business"); err != nil {
			return err
		}
	}
	return nil
}

// withdrawOpen withdraws the business's open interest, if any, and the review permission with it.
func withdrawOpen(ctx context.Context, tx pgx.Tx, p *authz.Principal, note string) (*uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `UPDATE funding_interests SET status = 'withdrawn', withdrawn_at = now(), review_permission = false,
		health_snapshot = NULL, snapshot_at = NULL WHERE status NOT IN ('closed','withdrawn') RETURNING id`).Scan(&id)
	if database.NotFound(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if err := addEvent(ctx, tx, p.BusinessID, id, WithdrawnStatus, note, &p.UserID, "business"); err != nil {
		return nil, err
	}
	return &id, audit.Record(ctx, tx, "funding.interest.withdraw", "funding_interest", id.String(), nil, map[string]string{"note": note})
}

// ---- the business's side ---------------------------------------------------------------------

// Overview is the Funding Opportunities page.
type Overview struct {
	// Stage is coming_soon until the marketplace is released, then available.
	Stage string `json:"stage"`
	// InterestOpen is false until the disclosure behind it has been legally reviewed.
	InterestOpen       bool                    `json:"interest_open"`
	InterestClosedNote string                  `json:"interest_closed_note,omitempty"`
	SharingAvailable   bool                    `json:"sharing_available"`
	Interest           *Interest               `json:"interest"`
	Disclosure         *privacy.PolicyDocument `json:"disclosure"`
	DisclosureCurrent  bool                    `json:"disclosure_acknowledged"`
	ReviewPermission   string                  `json:"review_permission"`
	FundingUpdates     string                  `json:"funding_updates"`
	Opportunities      []Opportunity           `json:"opportunities"`
	Options            FormOptions             `json:"options"`
}

// FormOptions are the choices the interest form offers.
type FormOptions struct {
	FundingTypes []string `json:"funding_types"`
	Purposes     []string `json:"purposes"`
	Timeframes   []string `json:"timeframes"`
	Statuses     []string `json:"statuses"`
}

var options = FormOptions{FundingTypes: FundingTypes, Purposes: Purposes, Timeframes: Timeframes, Statuses: Statuses}

// interestGate refuses expressions of interest until the disclosure they rest on has been
// reviewed by counsel: the form launches only after that review (product decision, see ADR 0017).
func interestGate(ctx context.Context, q database.Querier) (*privacy.PolicyDocument, error) {
	d, err := privacy.CurrentDocument(ctx, q, privacy.DocFinancialDisclosure)
	if err != nil {
		return nil, err
	}
	if !d.LegalReviewed {
		return d, httpx.E(http.StatusServiceUnavailable, "pending_legal_review",
			"registering funding interest opens once the legal review of the funding services disclosure is complete")
	}
	return d, nil
}

func (s *Service) Overview(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Overview, error) {
	o := &Overview{Stage: "coming_soon", SharingAvailable: s.cfg.Features.On(config.ThirdPartySharing), Options: options, Opportunities: []Opportunity{}}
	if s.cfg.Features.On(config.FundingMarketplace) {
		o.Stage = "available"
		var err error
		if o.Opportunities, err = published(ctx, tx); err != nil {
			return nil, err
		}
	}
	d, err := interestGate(ctx, tx)
	o.InterestOpen = err == nil
	if err != nil {
		e, ok := err.(*httpx.Error)
		if !ok || e.Code != "pending_legal_review" {
			return nil, err
		}
		o.InterestClosedNote = e.Message
	}
	// The page links to the rendered document; the stored text has unfilled placeholders.
	d.Content = ""
	o.Disclosure = d
	if o.DisclosureCurrent, err = privacy.Acknowledged(ctx, tx, p.UserID, privacy.DocFinancialDisclosure); err != nil {
		return nil, err
	}
	if o.ReviewPermission, err = privacy.Current(ctx, tx, privacy.PurposeFundingReview, p.UserID, &p.BusinessID); err != nil {
		return nil, err
	}
	if o.FundingUpdates, err = privacy.Current(ctx, tx, privacy.PurposeFundingUpdates, p.UserID, nil); err != nil {
		return nil, err
	}
	var id uuid.UUID
	err = tx.QueryRow(ctx, `SELECT id FROM funding_interests ORDER BY (status IN ('closed','withdrawn')), created_at DESC LIMIT 1`).Scan(&id)
	if err == nil {
		o.Interest, err = interestByID(ctx, tx, id)
	} else if database.NotFound(err) {
		err = nil
	}
	return o, err
}

// InterestInput is the register-interest form.
type InterestInput struct {
	RequestedAmountCents  int64  `json:"requested_amount_cents"`
	FundingType           string `json:"funding_type"`
	FundingPurpose        string `json:"funding_purpose"`
	DesiredTimeframe      string `json:"desired_timeframe"`
	PreferredTermMonths   *int   `json:"preferred_term_months"`
	AdditionalInformation string `json:"additional_information"`
	ContactName           string `json:"contact_name"`
	ContactEmail          string `json:"contact_email"`
	ContactPhone          string `json:"contact_phone"`
	// ConsentToKeep is the funding_interest permission; the form cannot be sent without it.
	ConsentToKeep bool `json:"consent_to_keep"`
	// AllowReview lets the funding team read a financial summary taken now.
	AllowReview bool `json:"allow_review"`
	// FundingUpdates asks for emails when matching opportunities become available.
	FundingUpdates *bool `json:"funding_updates"`
	// DisclosureDocumentID is the version of the disclosure the form showed.
	DisclosureDocumentID *uuid.UUID `json:"disclosure_document_id"`
}

func (in *InterestInput) Validate() map[string]string {
	in.ContactName, in.ContactEmail, in.ContactPhone = strings.TrimSpace(in.ContactName), strings.ToLower(strings.TrimSpace(in.ContactEmail)), strings.TrimSpace(in.ContactPhone)
	in.AdditionalInformation = strings.TrimSpace(in.AdditionalInformation)
	v := validate.V{}
	v.Positive("requested_amount_cents", in.RequestedAmountCents)
	if in.RequestedAmountCents > 100_000_000_000_00 {
		v.Add("requested_amount_cents", "enter an amount up to R100 billion")
	}
	v.OneOf("funding_type", in.FundingType, FundingTypes...)
	v.OneOf("funding_purpose", in.FundingPurpose, Purposes...)
	v.OneOf("desired_timeframe", in.DesiredTimeframe, Timeframes...)
	if in.PreferredTermMonths != nil && (*in.PreferredTermMonths < 1 || *in.PreferredTermMonths > 360) {
		v.Add("preferred_term_months", "from 1 to 360 months")
	}
	v.MaxLen("additional_information", in.AdditionalInformation, 2000)
	v.Required("contact_name", in.ContactName)
	v.MaxLen("contact_name", in.ContactName, 200)
	v.Required("contact_email", in.ContactEmail)
	v.Email("contact_email", in.ContactEmail)
	v.MaxLen("contact_phone", in.ContactPhone, 40)
	if !in.ConsentToKeep {
		v.Add("consent_to_keep", "we need your permission to keep this information and contact you about it")
	}
	return v.Result()
}

func nullable(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// CreateInterest records an expression of interest and the permissions given with it.
func (s *Service) CreateInterest(ctx context.Context, tx pgx.Tx, p *authz.Principal, in InterestInput, ua string) (*Interest, error) {
	if _, err := interestGate(ctx, tx); err != nil {
		return nil, err
	}
	var open bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM funding_interests WHERE status NOT IN ('closed','withdrawn'))`).Scan(&open); err != nil {
		return nil, err
	}
	if open {
		return nil, httpx.Conflict("interest_exists", "this business already has a funding interest open; update it instead")
	}
	// The disclosure must be acknowledged in its current version; Record checks this.
	if err := privacy.Record(ctx, tx, privacy.RecordInput{Purpose: privacy.PurposeFundingInterest, UserID: p.UserID, BusinessID: &p.BusinessID,
		Status: privacy.Granted, Method: "funding_form", UserAgent: ua, DocumentID: in.DisclosureDocumentID}); err != nil {
		return nil, err
	}
	if err := s.setReview(ctx, tx, p, in.AllowReview, ua); err != nil {
		return nil, err
	}
	if in.FundingUpdates != nil {
		if err := setUpdates(ctx, tx, p, *in.FundingUpdates, ua); err != nil {
			return nil, err
		}
	}
	var id uuid.UUID
	if err := tx.QueryRow(ctx, `INSERT INTO funding_interests (business_id, submitted_by, requested_amount_cents, funding_type, funding_purpose,
		desired_timeframe, preferred_term_months, additional_information, industry, contact_name, contact_email, contact_phone)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,(SELECT industry FROM businesses WHERE id = $1),$9,$10,$11) RETURNING id`,
		p.BusinessID, p.UserID, in.RequestedAmountCents, in.FundingType, in.FundingPurpose, in.DesiredTimeframe, in.PreferredTermMonths,
		nullable(in.AdditionalInformation), in.ContactName, in.ContactEmail, nullable(in.ContactPhone)).Scan(&id); err != nil {
		return nil, err
	}
	if in.AllowReview {
		if err := snapshot(ctx, tx, id); err != nil {
			return nil, err
		}
	}
	if err := addEvent(ctx, tx, p.BusinessID, id, Submitted, "", &p.UserID, "business"); err != nil {
		return nil, err
	}
	if err := audit.Record(ctx, tx, "funding.interest.submit", "funding_interest", id.String(), nil,
		map[string]any{"funding_type": in.FundingType, "purpose": in.FundingPurpose, "review_permission": in.AllowReview}); err != nil {
		return nil, err
	}
	if err := notify.Holders(ctx, tx, authz.FundingManage, notify.Msg{Kind: "funding.interest", Title: "Funding interest registered",
		Body: "An expression of funding interest was registered for the business.", Link: "/funding", EntityType: "funding_interest", EntityID: &id}); err != nil {
		return nil, err
	}
	return interestByID(ctx, tx, id)
}

func snapshot(ctx context.Context, tx pgx.Tx, id uuid.UUID) error {
	sum, err := takeSummary(ctx, tx)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `UPDATE funding_interests SET review_permission = true, health_snapshot = $2, snapshot_at = now() WHERE id = $1`, id, sum)
	return err
}

// setReview records the review permission when it changes.
func (s *Service) setReview(ctx context.Context, tx pgx.Tx, p *authz.Principal, allow bool, ua string) error {
	cur, err := privacy.Current(ctx, tx, privacy.PurposeFundingReview, p.UserID, &p.BusinessID)
	if err != nil {
		return err
	}
	switch {
	case allow && cur != privacy.Granted:
		return privacy.Record(ctx, tx, privacy.RecordInput{Purpose: privacy.PurposeFundingReview, UserID: p.UserID, BusinessID: &p.BusinessID,
			Status: privacy.Granted, Method: "funding_form", UserAgent: ua})
	case !allow && cur == privacy.Granted:
		if err := privacy.Record(ctx, tx, privacy.RecordInput{Purpose: privacy.PurposeFundingReview, UserID: p.UserID, BusinessID: &p.BusinessID,
			Status: privacy.Withdrawn, Method: "funding_form", UserAgent: ua}); err != nil {
			return err
		}
		return eraseSummaries(ctx, tx, "Permission to review the financial summary was withdrawn; the summary was deleted.")
	case !allow && cur == "":
		return privacy.Record(ctx, tx, privacy.RecordInput{Purpose: privacy.PurposeFundingReview, UserID: p.UserID, BusinessID: &p.BusinessID,
			Status: privacy.Declined, Method: "funding_form", UserAgent: ua})
	}
	return nil
}

func setUpdates(ctx context.Context, tx pgx.Tx, p *authz.Principal, on bool, ua string) error {
	cur, err := privacy.Current(ctx, tx, privacy.PurposeFundingUpdates, p.UserID, nil)
	if err != nil {
		return err
	}
	status := ""
	switch {
	case on && cur != privacy.Granted:
		status = privacy.Granted
	case !on && cur == privacy.Granted:
		status = privacy.Withdrawn
	case !on && cur == "":
		status = privacy.Declined
	}
	if status == "" {
		return nil
	}
	return privacy.Record(ctx, tx, privacy.RecordInput{Purpose: privacy.PurposeFundingUpdates, UserID: p.UserID, Status: status, Method: "funding_form", UserAgent: ua})
}

// UpdateInput changes an interest while the funding team has not started on it, or has asked
// for more information.
type UpdateInput struct {
	RequestedAmountCents  int64  `json:"requested_amount_cents"`
	FundingType           string `json:"funding_type"`
	FundingPurpose        string `json:"funding_purpose"`
	DesiredTimeframe      string `json:"desired_timeframe"`
	PreferredTermMonths   *int   `json:"preferred_term_months"`
	AdditionalInformation string `json:"additional_information"`
	ContactName           string `json:"contact_name"`
	ContactEmail          string `json:"contact_email"`
	ContactPhone          string `json:"contact_phone"`
}

func (in *UpdateInput) Validate() map[string]string {
	full := InterestInput{RequestedAmountCents: in.RequestedAmountCents, FundingType: in.FundingType, FundingPurpose: in.FundingPurpose,
		DesiredTimeframe: in.DesiredTimeframe, PreferredTermMonths: in.PreferredTermMonths, AdditionalInformation: in.AdditionalInformation,
		ContactName: in.ContactName, ContactEmail: in.ContactEmail, ContactPhone: in.ContactPhone, ConsentToKeep: true}
	errs := full.Validate()
	in.ContactName, in.ContactEmail, in.ContactPhone, in.AdditionalInformation = full.ContactName, full.ContactEmail, full.ContactPhone, full.AdditionalInformation
	return errs
}

func (s *Service) UpdateInterest(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID, in UpdateInput) (*Interest, error) {
	var status string
	if err := tx.QueryRow(ctx, `SELECT status FROM funding_interests WHERE id = $1 FOR UPDATE`, id).Scan(&status); err != nil {
		return nil, err
	}
	if status != Submitted && status != AwaitingInformation {
		return nil, httpx.Conflict("not_editable", "an interest can be changed while it is submitted or awaiting information; it is %s", strings.ToLower(statusLabels[status]))
	}
	next := status
	note := "Details updated."
	if status == AwaitingInformation {
		next, note = Submitted, "Details updated in reply to the request for information."
	}
	if _, err := tx.Exec(ctx, `UPDATE funding_interests SET requested_amount_cents = $2, funding_type = $3, funding_purpose = $4, desired_timeframe = $5,
		preferred_term_months = $6, additional_information = $7, contact_name = $8, contact_email = $9, contact_phone = $10, status = $11 WHERE id = $1`,
		id, in.RequestedAmountCents, in.FundingType, in.FundingPurpose, in.DesiredTimeframe, in.PreferredTermMonths, nullable(in.AdditionalInformation),
		in.ContactName, in.ContactEmail, nullable(in.ContactPhone), next); err != nil {
		return nil, err
	}
	if err := addEvent(ctx, tx, p.BusinessID, id, next, note, &p.UserID, "business"); err != nil {
		return nil, err
	}
	if err := audit.Record(ctx, tx, "funding.interest.update", "funding_interest", id.String(), nil, map[string]string{"status": next}); err != nil {
		return nil, err
	}
	return interestByID(ctx, tx, id)
}

// ReviewInput grants or withdraws the funding team's access to a financial summary.
type ReviewInput struct {
	Allow bool `json:"allow"`
}

func (s *Service) SetReview(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID, in ReviewInput, ua string) (*Interest, error) {
	var status string
	if err := tx.QueryRow(ctx, `SELECT status FROM funding_interests WHERE id = $1 FOR UPDATE`, id).Scan(&status); err != nil {
		return nil, err
	}
	if in.Allow && (status == Closed || status == WithdrawnStatus) {
		return nil, httpx.Conflict("interest_closed", "this interest is %s", strings.ToLower(statusLabels[status]))
	}
	if err := s.setReview(ctx, tx, p, in.Allow, ua); err != nil {
		return nil, err
	}
	if in.Allow {
		// Taking a new summary replaces the old one, so the team reads current figures.
		if err := snapshot(ctx, tx, id); err != nil {
			return nil, err
		}
		if err := addEvent(ctx, tx, p.BusinessID, id, status, "Permission given to review a financial summary taken now.", &p.UserID, "business"); err != nil {
			return nil, err
		}
	}
	if err := audit.Record(ctx, tx, "funding.interest.review_permission", "funding_interest", id.String(), nil, map[string]bool{"allow": in.Allow}); err != nil {
		return nil, err
	}
	return interestByID(ctx, tx, id)
}

func (s *Service) WithdrawInterest(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID, ua string) (*Interest, error) {
	var status string
	if err := tx.QueryRow(ctx, `SELECT status FROM funding_interests WHERE id = $1`, id).Scan(&status); err != nil {
		return nil, err
	}
	if status == Closed || status == WithdrawnStatus {
		return nil, httpx.Conflict("interest_closed", "this interest is already %s", strings.ToLower(statusLabels[status]))
	}
	if _, err := withdrawOpen(ctx, tx, p, "Withdrawn by the business."); err != nil {
		return nil, err
	}
	for _, code := range []string{privacy.PurposeFundingInterest, privacy.PurposeFundingReview} {
		cur, err := privacy.Current(ctx, tx, code, p.UserID, &p.BusinessID)
		if err != nil {
			return nil, err
		}
		if cur == privacy.Granted {
			if err := privacy.Record(ctx, tx, privacy.RecordInput{Purpose: code, UserID: p.UserID, BusinessID: &p.BusinessID, Status: privacy.Withdrawn,
				Method: "funding_form", Note: "withdrawn with the funding interest", UserAgent: ua}); err != nil {
				return nil, err
			}
		}
	}
	return interestByID(ctx, tx, id)
}

// ---- email ---------------------------------------------------------------------------------------

var sast = time.FixedZone("SAST", 2*3600)

// Subjects never carry financial figures: an inbox preview is not a safe place for them.
func (s *Service) confirm(ctx context.Context, in *Interest) {
	e := mailer.Email{Site: s.cfg.PublicURL, Footer: "Sent to " + in.ContactEmail + " because this address was given as the contact for a funding interest."}
	e.Eyebrow = "Funding interest " + in.Reference
	e.Title = "We received your funding interest"
	e.Lead = []string{"Hello " + in.ContactName + ", thank you for registering interest in funding. Our funding team will review it and contact you."}
	e.Panels = []mailer.Panel{{Rows: []mailer.Row{{Label: "Reference", Value: in.Reference, Mono: true}, {Label: "Status", Value: in.StatusLabel},
		{Label: "Registered", Value: in.CreatedAt.In(sast).Format("2 January 2006")}}}}
	e.Body = []string{"This is not a credit application. Nothing about your business has been sent to a lender or funder, and nothing will be without your separate, specific authorisation."}
	e.Button = &mailer.Button{Label: "View funding interest", URL: s.cfg.PublicURL + "/funding"}
	s.send(ctx, e.Message(in.ContactEmail, "Funding interest "+in.Reference+" received"))
}

func (s *Service) send(ctx context.Context, m mailer.Message) {
	if err := s.mail.Send(ctx, m); err != nil {
		slog.WarnContext(ctx, "funding email", "subject", m.Subject, "err", err)
	}
}
