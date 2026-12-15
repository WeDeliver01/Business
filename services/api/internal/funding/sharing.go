package funding

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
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
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
	"github.com/wedeliver01/business-os/services/api/internal/privacy"
	"github.com/wedeliver01/business-os/services/api/internal/reports"
)

// PackageSchema versions the financial data package. Change it whenever a field changes meaning.
const PackageSchema = "myb.financial-package/1"

// DataCategories are what a business can choose to share, as data_sharing_authorisations allows.
var DataCategories = []string{"business_profile", "financial_statements", "cash_flow", "receivables_payables",
	"financial_health", "funding_readiness", "bank_reconciliation_status"}

func featureDisabled(what string) error {
	return httpx.E(http.StatusForbidden, "feature_disabled", "%s is not available yet", what)
}

// ---- opportunities --------------------------------------------------------------------------

// Opportunity is a funding product a verified provider offers.
type Opportunity struct {
	ID                uuid.UUID       `json:"id" db:"id"`
	ProviderID        *uuid.UUID      `json:"provider_id" db:"provider_id"`
	ProviderName      *string         `json:"provider_name" db:"provider_name"`
	Title             string          `json:"title" db:"title"`
	Description       string          `json:"description" db:"description"`
	FundingType       string          `json:"funding_type" db:"funding_type"`
	MinAmountCents    *int64          `json:"min_amount_cents" db:"min_amount_cents"`
	MaxAmountCents    *int64          `json:"max_amount_cents" db:"max_amount_cents"`
	Eligibility       json.RawMessage `json:"eligibility" db:"eligibility"`
	InterestRateInfo  string          `json:"interest_rate_info" db:"interest_rate_info"`
	FeesInfo          string          `json:"fees_info" db:"fees_info"`
	RepaymentInfo     string          `json:"repayment_info" db:"repayment_info"`
	ApplicationURL    *string         `json:"application_url" db:"application_url"`
	ApplicationMethod string          `json:"application_method" db:"application_method"`
	StartDate         *web.Date       `json:"start_date" db:"start_date"`
	EndDate           *web.Date       `json:"end_date" db:"end_date"`
	Status            string          `json:"status" db:"status"`
	CreatedAt         time.Time       `json:"created_at" db:"created_at"`
	UpdatedAt         time.Time       `json:"updated_at" db:"updated_at"`
}

const opportunityCols = `o.id, o.provider_id, p.name AS provider_name, o.title, o.description, o.funding_type, o.min_amount_cents, o.max_amount_cents,
	o.eligibility, o.interest_rate_info, o.fees_info, o.repayment_info, o.application_url, o.application_method, o.start_date, o.end_date,
	o.status, o.created_at, o.updated_at FROM funding_opportunities o LEFT JOIN funding_providers p ON p.id = o.provider_id`

// published lists what a business may see: published, from an active verified provider, in date.
func published(ctx context.Context, q database.Querier) ([]Opportunity, error) {
	return database.Collect[Opportunity](q.Query(ctx, `SELECT `+opportunityCols+`
		WHERE o.status = 'published' AND p.verification_status = 'verified' AND p.active
		  AND (o.start_date IS NULL OR o.start_date <= current_date) AND (o.end_date IS NULL OR o.end_date >= current_date)
		ORDER BY o.title`))
}

// ---- authorisations ------------------------------------------------------------------------------

// Authorisation is a business's specific permission to share named information with one funder.
type Authorisation struct {
	ID                uuid.UUID  `json:"id" db:"id"`
	RecipientID       uuid.UUID  `json:"recipient_id" db:"recipient_id"`
	RecipientName     string     `json:"recipient_name" db:"recipient_name"`
	FundingInterestID *uuid.UUID `json:"funding_interest_id" db:"funding_interest_id"`
	OpportunityID     *uuid.UUID `json:"opportunity_id" db:"opportunity_id"`
	DataCategories    []string   `json:"data_categories" db:"data_categories"`
	Purpose           string     `json:"purpose" db:"purpose"`
	NoticeVersion     string     `json:"notice_version" db:"notice_version"`
	Status            string     `json:"status" db:"status"`
	// State adds expired to the stored status.
	State        string     `json:"state" db:"-"`
	AuthorisedBy string     `json:"authorised_by" db:"authorised_by"`
	AuthorisedAt time.Time  `json:"authorised_at" db:"authorised_at"`
	ExpiresAt    time.Time  `json:"expires_at" db:"expires_at"`
	WithdrawnAt  *time.Time `json:"withdrawn_at" db:"withdrawn_at"`
	Disclosures  int        `json:"disclosures" db:"disclosures"`
}

const authorisationCols = `a.id, a.recipient_id, p.name AS recipient_name, a.funding_interest_id, a.opportunity_id, a.data_categories, a.purpose,
	d.version AS notice_version, a.status, u.full_name AS authorised_by, a.authorised_at, a.expires_at, a.withdrawn_at,
	(SELECT count(*) FROM data_disclosure_logs l WHERE l.authorisation_id = a.id AND l.outcome = 'succeeded')::int AS disclosures
	FROM data_sharing_authorisations a JOIN funding_providers p ON p.id = a.recipient_id
	JOIN legal_documents d ON d.id = a.notice_document_id JOIN users u ON u.id = a.authorised_by`

func authorisations(ctx context.Context, q database.Querier, where string, args ...any) ([]Authorisation, error) {
	rows, err := database.Collect[Authorisation](q.Query(ctx, `SELECT `+authorisationCols+` `+where, args...))
	now := time.Now()
	for i := range rows {
		rows[i].State = rows[i].Status
		if rows[i].Status == "active" && !rows[i].ExpiresAt.After(now) {
			rows[i].State = "expired"
		}
	}
	return rows, err
}

func authorisationByID(ctx context.Context, q database.Querier, id uuid.UUID) (*Authorisation, error) {
	rows, err := authorisations(ctx, q, `WHERE a.id = $1`, id)
	if err != nil {
		return nil, err
	}
	if len(rows) == 0 {
		return nil, httpx.NotFound("authorisation")
	}
	return &rows[0], nil
}

// Recipient is a funder a business can authorise: verified, active and approved for sharing.
type Recipient struct {
	ID                uuid.UUID `json:"id" db:"id"`
	Name              string    `json:"name" db:"name"`
	ProviderType      string    `json:"provider_type" db:"provider_type"`
	RegulatoryStatus  *string   `json:"regulatory_status" db:"regulatory_status"`
	IntegrationStatus string    `json:"integration_status" db:"integration_status"`
}

func recipients(ctx context.Context, q database.Querier) ([]Recipient, error) {
	return database.Collect[Recipient](q.Query(ctx, `SELECT id, name, provider_type, regulatory_status, integration_status FROM funding_providers
		WHERE verification_status = 'verified' AND active AND sharing_status = 'approved' ORDER BY name`))
}

// AuthorisationInput is one authorisation, given on the page that shows the notice.
type AuthorisationInput struct {
	RecipientID       uuid.UUID  `json:"recipient_id"`
	OpportunityID     *uuid.UUID `json:"opportunity_id"`
	FundingInterestID *uuid.UUID `json:"funding_interest_id"`
	DataCategories    []string   `json:"data_categories"`
	ExpiresInDays     int        `json:"expires_in_days"`
	NoticeDocumentID  uuid.UUID  `json:"notice_document_id"`
	// Confirm is the explicit statement that the business authorises this sharing.
	Confirm bool `json:"confirm"`
}

func (in *AuthorisationInput) Validate() map[string]string {
	errs := map[string]string{}
	if in.RecipientID == uuid.Nil {
		errs["recipient_id"] = "choose who to share with"
	}
	if len(in.DataCategories) == 0 {
		errs["data_categories"] = "choose what to share"
	}
	seen := map[string]bool{}
	for _, c := range in.DataCategories {
		if !slices.Contains(DataCategories, c) || seen[c] {
			errs["data_categories"] = "choose from the listed categories, each once"
		}
		seen[c] = true
	}
	if in.ExpiresInDays < 1 || in.ExpiresInDays > 90 {
		errs["expires_in_days"] = "from 1 to 90 days"
	}
	if in.NoticeDocumentID == uuid.Nil {
		errs["notice_document_id"] = "read the sharing authorisation notice first"
	}
	if !in.Confirm {
		errs["confirm"] = "confirm that you authorise this sharing"
	}
	return errs
}

// noticeGate is the notice an authorisation is given against: published and legally reviewed.
func noticeGate(ctx context.Context, q database.Querier) (*privacy.PolicyDocument, error) {
	d, err := privacy.CurrentDocument(ctx, q, privacy.DocFundingAuthority)
	if err != nil {
		return nil, err
	}
	if !d.LegalReviewed {
		return d, httpx.E(http.StatusServiceUnavailable, "pending_legal_review", "sharing with funders opens once the legal review of the authorisation notice is complete")
	}
	return d, nil
}

func (s *Service) Authorise(ctx context.Context, tx pgx.Tx, p *authz.Principal, in AuthorisationInput, ua string) (*Authorisation, error) {
	if !s.cfg.Features.On(config.ThirdPartySharing) {
		return nil, featureDisabled("sharing information with funders")
	}
	if _, err := noticeGate(ctx, tx); err != nil {
		return nil, err
	}
	var ok bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM funding_providers WHERE id = $1 AND verification_status = 'verified' AND active AND sharing_status = 'approved')`,
		in.RecipientID).Scan(&ok); err != nil {
		return nil, err
	}
	if !ok {
		return nil, httpx.Invalid(map[string]string{"recipient_id": "this funder is not available for sharing"})
	}
	// Record checks the notice shown is the version in force.
	if err := privacy.Record(ctx, tx, privacy.RecordInput{Purpose: privacy.PurposeThirdPartySharing, UserID: p.UserID, BusinessID: &p.BusinessID,
		DocumentID: &in.NoticeDocumentID, Status: privacy.Granted, Method: "sharing_authorisation", UserAgent: ua}); err != nil {
		return nil, err
	}
	var id uuid.UUID
	if err := tx.QueryRow(ctx, `INSERT INTO data_sharing_authorisations (business_id, authorised_by, recipient_id, funding_interest_id, opportunity_id,
		data_categories, purpose, notice_document_id, expires_at) VALUES ($1,$2,$3,$4,$5,$6,'funding_assessment',$7, now() + make_interval(days => $8)) RETURNING id`,
		p.BusinessID, p.UserID, in.RecipientID, in.FundingInterestID, in.OpportunityID, in.DataCategories, in.NoticeDocumentID, in.ExpiresInDays).Scan(&id); err != nil {
		return nil, err
	}
	if err := audit.Record(ctx, tx, "funding.authorise", "data_sharing_authorisation", id.String(), nil,
		map[string]any{"recipient_id": in.RecipientID, "categories": in.DataCategories, "days": in.ExpiresInDays}); err != nil {
		return nil, err
	}
	return authorisationByID(ctx, tx, id)
}

// WithdrawAuthorisation stops future sharing under an authorisation. It is always available,
// whatever features are turned on.
func (s *Service) WithdrawAuthorisation(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID, ua string) (*Authorisation, error) {
	tag, err := tx.Exec(ctx, `UPDATE data_sharing_authorisations SET status = 'withdrawn', withdrawn_at = now(), withdrawn_by = $2 WHERE id = $1 AND status = 'active'`, id, p.UserID)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		if _, err := authorisationByID(ctx, tx, id); err != nil {
			return nil, err
		}
		return nil, httpx.Conflict("already_withdrawn", "this authorisation is already withdrawn")
	}
	var others bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM data_sharing_authorisations WHERE status = 'active' AND expires_at > now())`).Scan(&others); err != nil {
		return nil, err
	}
	if !others {
		cur, err := privacy.Current(ctx, tx, privacy.PurposeThirdPartySharing, p.UserID, &p.BusinessID)
		if err != nil {
			return nil, err
		}
		if cur == privacy.Granted {
			if err := privacy.Record(ctx, tx, privacy.RecordInput{Purpose: privacy.PurposeThirdPartySharing, UserID: p.UserID, BusinessID: &p.BusinessID,
				Status: privacy.Withdrawn, Method: "sharing_authorisation", Note: "last authorisation withdrawn", UserAgent: ua}); err != nil {
				return nil, err
			}
		}
	}
	if err := audit.Record(ctx, tx, "funding.authorisation.withdraw", "data_sharing_authorisation", id.String(), nil, nil); err != nil {
		return nil, err
	}
	return authorisationByID(ctx, tx, id)
}

// ---- the disclosure gate ---------------------------------------------------------------------------

// rejection is a gate refusal: the transfer does not happen, and the attempt is logged.
type rejection struct {
	status int
	code   string
	reason string
}

func (r *rejection) Error() string { return r.reason }

func reject(status int, code, reason string) *rejection { return &rejection{status, code, reason} }

// DiscloseInput narrows a transfer to some of the authorised categories; empty means all.
type DiscloseInput struct {
	DataCategories []string `json:"data_categories"`
}

// Disclosure is the result of a transfer that passed the gate.
type Disclosure struct {
	Log DisclosureLog `json:"log"`
	// Package is the sealed package, byte for byte what package_sha256 hashes, for mode A.
	Package json.RawMessage `json:"package,omitempty"`
}

// DisclosureLog is one transfer attempt.
type DisclosureLog struct {
	ID                uuid.UUID  `json:"id" db:"id"`
	AuthorisationID   *uuid.UUID `json:"authorisation_id" db:"authorisation_id"`
	RecipientName     *string    `json:"recipient_name" db:"recipient_name"`
	DataCategories    []string   `json:"data_categories" db:"data_categories"`
	TransferMethod    string     `json:"transfer_method" db:"transfer_method"`
	TransferReference *string    `json:"transfer_reference" db:"transfer_reference"`
	SchemaVersion     *string    `json:"schema_version" db:"schema_version"`
	PackageSHA256     *string    `json:"package_sha256" db:"package_sha256"`
	Outcome           string     `json:"outcome" db:"outcome"`
	Reason            *string    `json:"reason" db:"reason"`
	DisclosedBy       *string    `json:"disclosed_by" db:"disclosed_by"`
	DisclosedAt       time.Time  `json:"disclosed_at" db:"disclosed_at"`
}

const logCols = `l.id, l.authorisation_id, p.name AS recipient_name, l.data_categories, l.transfer_method, l.transfer_reference, l.schema_version,
	l.package_sha256, l.outcome, l.reason, u.full_name AS disclosed_by, l.disclosed_at
	FROM data_disclosure_logs l LEFT JOIN funding_providers p ON p.id = l.recipient_id LEFT JOIN users u ON u.id = l.disclosed_by`

// Disclose runs the gate and, when every check passes, prepares the package and records the
// transfer. The checks, in order:
//
//  1. third-party sharing is turned on for this deployment;
//  2. the person holds funding.manage in this business;
//  3. the authorisation exists in this business;
//  4. it has not been withdrawn;
//  5. it has not expired;
//  6. the business's third-party disclosure permission is currently granted;
//  7. the notice it was given against is still the version in force, and legally reviewed;
//  8. the recipient is still verified, active and approved for sharing;
//  9. every category requested is one the authorisation names;
//  10. the purpose is the authorised one and a transfer method is available for the recipient.
//
// The checks run inside the transaction that records the transfer, with the authorisation and
// the recipient locked, so nothing can change between checking and recording. A refusal rolls
// that transaction back and is logged in a transaction of its own.
func (s *Service) Disclose(ctx context.Context, id uuid.UUID, in DiscloseInput) (*Disclosure, error) {
	p := authz.From(ctx)
	if p == nil {
		return nil, httpx.Unauthorized
	}
	var out *Disclosure
	var logRejection func() error
	err := s.db.Tx(ctx, p.Scope(), func(tx pgx.Tx) error {
		var a struct {
			recipient  uuid.UUID
			categories []string
			purpose    string
			status     string
			expires    time.Time
			notice     uuid.UUID
		}
		// 3
		err := tx.QueryRow(ctx, `SELECT recipient_id, data_categories, purpose, status, expires_at, notice_document_id
			FROM data_sharing_authorisations WHERE id = $1 FOR UPDATE`, id).Scan(&a.recipient, &a.categories, &a.purpose, &a.status, &a.expires, &a.notice)
		if database.NotFound(err) {
			return httpx.NotFound("authorisation")
		}
		if err != nil {
			return err
		}
		requested := in.DataCategories
		if len(requested) == 0 {
			requested = a.categories
		}
		gate := func() *rejection {
			switch {
			case !s.cfg.Features.On(config.ThirdPartySharing): // 1
				return reject(http.StatusForbidden, "feature_disabled", "third-party sharing is not turned on")
			case !p.Can(authz.FundingManage): // 2
				return reject(http.StatusForbidden, "forbidden", "the person does not hold funding.manage")
			case a.status != "active": // 4
				return reject(http.StatusConflict, "authorisation_withdrawn", "the authorisation was withdrawn")
			case !a.expires.After(time.Now()): // 5
				return reject(http.StatusConflict, "authorisation_expired", "the authorisation expired on "+a.expires.In(sast).Format("2 January 2006"))
			}
			if cur, err := privacy.Current(ctx, tx, privacy.PurposeThirdPartySharing, p.UserID, &p.BusinessID); err != nil || cur != privacy.Granted { // 6
				return reject(http.StatusForbidden, "permission_required", "the business's permission to share with third parties is not granted")
			}
			notice, err := privacy.CurrentDocument(ctx, tx, privacy.DocFundingAuthority) // 7
			if err != nil || notice.ID != a.notice || !notice.LegalReviewed {
				return reject(http.StatusConflict, "notice_changed", "the authorisation notice has changed since this authorisation was given; authorise again")
			}
			var verified, active bool
			var sharing, integration string
			if err := tx.QueryRow(ctx, `SELECT verification_status = 'verified', active, sharing_status, integration_status FROM funding_providers WHERE id = $1 FOR SHARE`,
				a.recipient).Scan(&verified, &active, &sharing, &integration); err != nil || !verified || !active || sharing != "approved" { // 8
				return reject(http.StatusConflict, "recipient_unavailable", "the recipient is no longer verified and approved for sharing")
			}
			for _, c := range requested { // 9
				if !slices.Contains(a.categories, c) {
					return reject(http.StatusForbidden, "category_not_authorised", "the authorisation does not cover "+strings.ReplaceAll(c, "_", " "))
				}
			}
			if a.purpose != "funding_assessment" { // 10
				return reject(http.StatusForbidden, "purpose_mismatch", "the purpose is not the authorised one")
			}
			return nil
		}
		if r := gate(); r != nil {
			logRejection = func() error {
				return s.db.Tx(context.WithoutCancel(ctx), p.Scope(), func(tx pgx.Tx) error {
					_, err := tx.Exec(ctx, `INSERT INTO data_disclosure_logs (business_id, authorisation_id, recipient_id, data_categories, transfer_method, outcome, reason, disclosed_by)
						VALUES ($1,$2,$3,$4,'document','rejected',$5,$6)`, p.BusinessID, id, a.recipient, requested, r.code+": "+r.reason, p.UserID)
					return err
				})
			}
			return r
		}
		pkg, err := BuildPackage(ctx, tx, requested, web.Today())
		if err != nil {
			return err
		}
		var name string
		if err := tx.QueryRow(ctx, `SELECT name FROM funding_providers WHERE id = $1`, a.recipient).Scan(&name); err != nil {
			return err
		}
		pkg.Authorisation = &PackageAuthorisation{ID: id, Recipient: name, Purpose: a.purpose, Categories: a.categories, ExpiresAt: a.expires}
		raw, sum, err := pkg.Seal()
		if err != nil {
			return err
		}
		method, ref, err := s.transfer(ctx, tx, a.recipient, pkg, raw)
		if err != nil {
			return err
		}
		var logID uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO data_disclosure_logs (business_id, authorisation_id, recipient_id, data_categories, transfer_method, transfer_reference,
			schema_version, package_sha256, outcome, disclosed_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'succeeded',$9) RETURNING id`,
			p.BusinessID, id, a.recipient, requested, method, ref, PackageSchema, sum, p.UserID).Scan(&logID); err != nil {
			return err
		}
		if err := audit.Record(ctx, tx, "funding.disclose", "data_sharing_authorisation", id.String(), nil,
			map[string]any{"categories": requested, "sha256": sum, "method": method}); err != nil {
			return err
		}
		log, err := database.One[DisclosureLog](tx.Query(ctx, `SELECT `+logCols+` WHERE l.id = $1`, logID))
		if err != nil {
			return err
		}
		out = &Disclosure{Log: log}
		if method == "document" {
			out.Package = raw
		}
		return nil
	})
	var r *rejection
	if errors.As(err, &r) {
		if logRejection != nil {
			if lerr := logRejection(); lerr != nil {
				return nil, lerr
			}
		}
		return nil, httpx.E(r.status, r.code, "not shared: %s", r.reason)
	}
	return out, err
}

// transfer hands the package over. Mode A (document) prepares the package for the business to
// deliver; mode B (api) needs provider_integrations and a registered integration; mode C
// (embedded) is not built.
func (s *Service) transfer(ctx context.Context, tx pgx.Tx, recipient uuid.UUID, pkg *Package, raw []byte) (string, *string, error) {
	var integration string
	if err := tx.QueryRow(ctx, `SELECT integration_status FROM funding_providers WHERE id = $1`, recipient).Scan(&integration); err != nil {
		return "", nil, err
	}
	if integration == "api" && s.cfg.Features.On(config.ProviderIntegrations) {
		if in, ok := s.integrations[recipient]; ok {
			ref, err := in.Submit(ctx, pkg, raw)
			if err != nil {
				return "", nil, httpx.E(http.StatusBadGateway, "transfer_failed", "the funder's system did not accept the package")
			}
			return "api", &ref, nil
		}
	}
	return "document", nil, nil
}

// Integration is a connector to one funder's system (mode B). It receives the sealed package and
// returns the funder's reference. Each connector is built and reviewed separately; none ships yet.
type Integration interface {
	Submit(ctx context.Context, pkg *Package, raw []byte) (reference string, err error)
}

// RegisterIntegration connects a provider's system. Called at start-up by a deployment that has one.
func (s *Service) RegisterIntegration(provider uuid.UUID, in Integration) {
	s.integrations[provider] = in
}

// ---- the package ------------------------------------------------------------------------------

// Package is the versioned financial data package. Every section is present only when its
// category is authorised, and every figure keeps the engine's meaning: a figure the records
// cannot support is null with a reason, never zero.
type Package struct {
	Schema        string                `json:"schema"`
	GeneratedAt   time.Time             `json:"generated_at"`
	AsOf          web.Date              `json:"as_of"`
	Authorisation *PackageAuthorisation `json:"authorisation,omitempty"`
	Categories    []string              `json:"categories"`
	Verification  []string              `json:"verification_notes"`

	BusinessProfile     *BusinessProfile               `json:"business_profile,omitempty"`
	FinancialStatements *Statements                    `json:"financial_statements,omitempty"`
	CashFlow            *CashFlowSection               `json:"cash_flow,omitempty"`
	ReceivablesPayables *PackageAgeing                 `json:"receivables_payables,omitempty"`
	FinancialHealth     *intelligence.HealthAssessment `json:"financial_health,omitempty"`
	FundingReadiness    *intelligence.FundingReadiness `json:"funding_readiness,omitempty"`
	BankReconciliation  *intelligence.DataQuality      `json:"bank_reconciliation_status,omitempty"`
}

type PackageAuthorisation struct {
	ID         uuid.UUID `json:"id"`
	Recipient  string    `json:"recipient"`
	Purpose    string    `json:"purpose"`
	Categories []string  `json:"categories"`
	ExpiresAt  time.Time `json:"expires_at"`
}

type BusinessProfile struct {
	LegalName          string  `json:"legal_name"`
	TradingName        *string `json:"trading_name"`
	RegistrationNumber *string `json:"registration_number"`
	// RegistrationVerified is always false: nobody has checked the number against the register.
	RegistrationVerified bool    `json:"registration_verified"`
	VATNumber            *string `json:"vat_number"`
	Industry             *string `json:"industry"`
	FinancialYearEnd     int     `json:"financial_year_end_month"`
	Address              *string `json:"address"`
}

type Statements struct {
	ProfitAndLoss *reports.ProfitAndLoss `json:"profit_and_loss_12_months"`
	BalanceSheet  *reports.BalanceSheet  `json:"balance_sheet"`
}

type CashFlowSection struct {
	Statement *reports.CashFlow             `json:"cash_flow_12_months"`
	Months    []intelligence.FinancialMonth `json:"months"`
	Metrics   []intelligence.MetricGroup    `json:"metrics"`
}

type PackageAgeing struct {
	Receivables *reports.Ageing `json:"aged_receivables"`
	Payables    *reports.Ageing `json:"aged_payables"`
}

// BuildPackage assembles the categories asked for, as of a date. It does not check permission:
// Disclose does, and the preview is shown only to the business itself.
func BuildPackage(ctx context.Context, q database.Querier, categories []string, asOf time.Time) (*Package, error) {
	pkg := &Package{Schema: PackageSchema, GeneratedAt: time.Now().UTC(), AsOf: web.D(asOf), Categories: categories,
		Verification: []string{
			"Figures are calculated from records the business keeps in Mind your Business. They are not audited.",
			"Bank feeds are not available: bank statements are imported by the business, so no figure is bank connected.",
			"Nothing in this package has been verified by an independent party.",
		}}
	has := func(c string) bool { return slices.Contains(categories, c) }
	from := asOf.AddDate(-1, 0, 1)
	var err error
	if has("business_profile") {
		b := &BusinessProfile{}
		if err := q.QueryRow(ctx, `SELECT legal_name, trading_name, registration_number, vat_number, industry, financial_year_end_month, address
			FROM businesses WHERE id = app_business_id()`).Scan(&b.LegalName, &b.TradingName, &b.RegistrationNumber, &b.VATNumber, &b.Industry, &b.FinancialYearEnd, &b.Address); err != nil {
			return nil, err
		}
		pkg.BusinessProfile = b
	}
	if has("financial_statements") {
		st := &Statements{}
		if st.ProfitAndLoss, err = reports.ProfitAndLossFor(ctx, q, from, asOf, reports.Dims{}); err != nil {
			return nil, err
		}
		if st.BalanceSheet, err = reports.BalanceSheetAsOf(ctx, q, asOf); err != nil {
			return nil, err
		}
		pkg.FinancialStatements = st
	}
	if has("cash_flow") {
		cf := &CashFlowSection{}
		if cf.Statement, err = reports.CashFlowFor(ctx, q, from, asOf); err != nil {
			return nil, err
		}
		m, err := intelligence.Metrics(ctx, q, asOf, "cash_flow", "liquidity")
		if err != nil {
			return nil, err
		}
		cf.Months, cf.Metrics = m.Months, m.Groups
		pkg.CashFlow = cf
	}
	if has("receivables_payables") {
		ag := &PackageAgeing{}
		if ag.Receivables, err = reports.AgeingAsOf(ctx, q, "receivables", asOf); err != nil {
			return nil, err
		}
		if ag.Payables, err = reports.AgeingAsOf(ctx, q, "payables", asOf); err != nil {
			return nil, err
		}
		pkg.ReceivablesPayables = ag
	}
	if has("financial_health") || has("bank_reconciliation_status") {
		h, err := intelligence.Health(ctx, q, asOf)
		if err != nil {
			return nil, err
		}
		if has("financial_health") {
			pkg.FinancialHealth = h
		}
		if has("bank_reconciliation_status") {
			dq := h.DataQuality
			pkg.BankReconciliation = &dq
		}
	}
	if has("funding_readiness") {
		if pkg.FundingReadiness, err = intelligence.Readiness(ctx, q, asOf); err != nil {
			return nil, err
		}
	}
	return pkg, nil
}

// Seal serialises the package and hashes exactly the bytes that are transferred.
func (pkg *Package) Seal() ([]byte, string, error) {
	raw, err := json.Marshal(pkg)
	if err != nil {
		return nil, "", err
	}
	h := sha256.Sum256(raw)
	return raw, hex.EncodeToString(h[:]), nil
}
