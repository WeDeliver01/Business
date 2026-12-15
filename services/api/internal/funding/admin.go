package funding

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net/http"
	"strconv"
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

// AdminRoutes are the console's funding desk. The console reads what a business registered, and
// a financial summary only where the business currently permits it; never the books (ADR 0015).
func (h *Handler) AdminRoutes(r chi.Router) {
	r.Get("/funding/overview", h.adminOverview)
	r.Get("/funding/interests", h.adminInterests)
	r.Get("/funding/interests/export", h.adminExport)
	r.Get("/funding/interests/{interestID}", h.adminInterest)
	r.Post("/funding/interests/{interestID}/status", h.adminSetStatus)
	r.Get("/funding/providers", h.adminProviders)
	r.Post("/funding/providers", h.adminCreateProvider)
	r.Patch("/funding/providers/{providerID}", h.adminUpdateProvider)
	r.Post("/funding/providers/{providerID}/verify", h.adminVerifyProvider)
	r.Post("/funding/providers/{providerID}/suspend", h.adminSuspendProvider)
	r.Post("/funding/providers/{providerID}/sharing", h.adminSharing)
	r.Get("/funding/opportunities", h.adminOpportunities)
	r.Post("/funding/opportunities", h.adminCreateOpportunity)
	r.Patch("/funding/opportunities/{opportunityID}", h.adminUpdateOpportunity)
	r.Post("/funding/opportunities/{opportunityID}/status", h.adminOpportunityStatus)
	r.Post("/funding/opportunities/{opportunityID}/notify", h.adminNotifyOpportunity)
	r.Get("/funding/disclosures", h.adminDisclosures)
}

// ---- overview -------------------------------------------------------------------------------

type Count struct {
	Key   string `json:"key" db:"key"`
	Count int64  `json:"count" db:"count"`
}

// AdminOverview is the funding dashboard.
type AdminOverview struct {
	Features            map[string]bool `json:"features"`
	OpenInterests       int64           `json:"open_interests"`
	TotalInterests      int64           `json:"total_interests"`
	RequestedOpenCents  int64           `json:"requested_open_cents"`
	ReviewPermissions   int64           `json:"review_permissions"`
	NewLast30Days       int64           `json:"new_last_30_days"`
	ByStatus            []Count         `json:"by_status"`
	ByType              []Count         `json:"by_funding_type"`
	ByPurpose           []Count         `json:"by_purpose"`
	ByIndustry          []Count         `json:"by_industry"`
	Providers           []Count         `json:"providers"`
	Opportunities       []Count         `json:"opportunities"`
	ActiveAuthorisation int64           `json:"active_authorisations"`
	FundingUpdatesOptIn int64           `json:"funding_updates_opt_ins"`
}

func counts(ctx context.Context, tx pgx.Tx, sql string) ([]Count, error) {
	return database.Collect[Count](tx.Query(ctx, sql))
}

// optedIn is the people whose latest decision on funding updates is granted.
const optedIn = `SELECT DISTINCT ON (r.user_id) r.user_id, r.status FROM permission_records r JOIN processing_purposes pp ON pp.id = r.purpose_id
	WHERE pp.code = 'funding_updates' AND r.business_id IS NULL ORDER BY r.user_id, r.seq DESC`

func (h *Handler) adminOverview(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*AdminOverview, error) {
		o := &AdminOverview{Features: map[string]bool{}}
		for _, f := range config.KnownFeatures {
			o.Features[string(f)] = h.svc.cfg.Features.On(f)
		}
		if err := tx.QueryRow(ctx, `SELECT count(*) FILTER (WHERE status NOT IN ('closed','withdrawn')), count(*),
			coalesce(sum(requested_amount_cents) FILTER (WHERE status NOT IN ('closed','withdrawn')), 0),
			count(*) FILTER (WHERE review_permission), count(*) FILTER (WHERE created_at > now() - interval '30 days') FROM funding_interests`).
			Scan(&o.OpenInterests, &o.TotalInterests, &o.RequestedOpenCents, &o.ReviewPermissions, &o.NewLast30Days); err != nil {
			return nil, err
		}
		var err error
		if o.ByStatus, err = counts(ctx, tx, `SELECT status AS key, count(*) AS count FROM funding_interests GROUP BY 1 ORDER BY 2 DESC`); err != nil {
			return nil, err
		}
		if o.ByType, err = counts(ctx, tx, `SELECT funding_type AS key, count(*) AS count FROM funding_interests GROUP BY 1 ORDER BY 2 DESC`); err != nil {
			return nil, err
		}
		if o.ByPurpose, err = counts(ctx, tx, `SELECT funding_purpose AS key, count(*) AS count FROM funding_interests GROUP BY 1 ORDER BY 2 DESC`); err != nil {
			return nil, err
		}
		if o.ByIndustry, err = counts(ctx, tx, `SELECT coalesce(nullif(industry,''), 'not given') AS key, count(*) AS count FROM funding_interests GROUP BY 1 ORDER BY 2 DESC LIMIT 12`); err != nil {
			return nil, err
		}
		if o.Providers, err = counts(ctx, tx, `SELECT verification_status AS key, count(*) AS count FROM funding_providers GROUP BY 1 ORDER BY 1`); err != nil {
			return nil, err
		}
		if o.Opportunities, err = counts(ctx, tx, `SELECT status AS key, count(*) AS count FROM funding_opportunities GROUP BY 1 ORDER BY 1`); err != nil {
			return nil, err
		}
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM data_sharing_authorisations WHERE status = 'active' AND expires_at > now()`).Scan(&o.ActiveAuthorisation); err != nil {
			return nil, err
		}
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM (`+optedIn+`) x WHERE status = 'granted'`).Scan(&o.FundingUpdatesOptIn); err != nil {
			return nil, err
		}
		return o, nil
	})
}

// ---- interests -------------------------------------------------------------------------------

// AdminInterest is an interest with the business it belongs to.
type AdminInterest struct {
	Interest
	BusinessID   uuid.UUID      `json:"business_id" db:"business_id"`
	BusinessName string         `json:"business_name" db:"business_name"`
	Summary      *ReviewSummary `json:"summary,omitempty" db:"-"`
	// SummaryNote explains why no summary is shown.
	SummaryNote string `json:"summary_note,omitempty" db:"-"`
}

const adminInterestCols = `i.id, i.reference, i.requested_amount_cents, i.funding_type, i.funding_purpose, i.desired_timeframe, i.preferred_term_months,
	i.additional_information, i.industry, i.contact_name, i.contact_email, i.contact_phone, i.status, i.review_permission, i.snapshot_at,
	u.full_name AS submitted_by, i.withdrawn_at, i.created_at, i.updated_at, i.business_id, coalesce(b.trading_name, b.legal_name) AS business_name
	FROM funding_interests i JOIN users u ON u.id = i.submitted_by JOIN businesses b ON b.id = i.business_id`

func interestFilters(r *http.Request) (string, []any, error) {
	where := []string{"true"}
	args := []any{}
	add := func(cond string, v any) {
		args = append(args, v)
		where = append(where, strings.ReplaceAll(cond, "?", "$"+strconv.Itoa(len(args))))
	}
	if v := web.QString(r, "status"); v != "" {
		if v == "open" {
			where = append(where, "i.status NOT IN ('closed','withdrawn')")
		} else {
			add("i.status = ?", v)
		}
	}
	if v := web.QString(r, "funding_type"); v != "" {
		add("i.funding_type = ?", v)
	}
	if v := web.QString(r, "purpose"); v != "" {
		add("i.funding_purpose = ?", v)
	}
	if v := web.QString(r, "industry"); v != "" {
		add("i.industry ILIKE '%' || ? || '%'", v)
	}
	if v := web.QString(r, "q"); v != "" {
		add("(i.reference ILIKE '%' || ? || '%' OR b.legal_name ILIKE '%' || ? || '%' OR b.trading_name ILIKE '%' || ? || '%')", v)
	}
	for _, f := range []struct{ name, cond string }{{"min_amount_cents", "i.requested_amount_cents >= ?"}, {"max_amount_cents", "i.requested_amount_cents <= ?"}} {
		if v := web.QString(r, f.name); v != "" {
			n, err := strconv.ParseInt(v, 10, 64)
			if err != nil || n < 0 {
				return "", nil, httpx.Invalid(map[string]string{f.name: "a whole number of cents"})
			}
			add(f.cond, n)
		}
	}
	return " WHERE " + strings.Join(where, " AND "), args, nil
}

func (h *Handler) adminInterests(w http.ResponseWriter, r *http.Request) {
	where, args, err := interestFilters(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[AdminInterest], error) {
		rows, err := database.Collect[AdminInterest](tx.Query(ctx, `SELECT `+adminInterestCols+where+` ORDER BY i.created_at DESC LIMIT 500`, args...))
		for i := range rows {
			rows[i].derive()
		}
		return httpx.List[AdminInterest]{Data: rows}, err
	})
}

// adminExport writes the filtered interests as CSV. It holds contact details, so every export
// is recorded in the platform audit.
func (h *Handler) adminExport(w http.ResponseWriter, r *http.Request) {
	where, args, err := interestFilters(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	p := authz.From(r.Context())
	var rows []AdminInterest
	err = h.db.Tx(r.Context(), p.Scope(), func(tx pgx.Tx) error {
		var err error
		if rows, err = database.Collect[AdminInterest](tx.Query(r.Context(), `SELECT `+adminInterestCols+where+` ORDER BY i.created_at DESC`, args...)); err != nil {
			return err
		}
		return audit.Platform(r.Context(), tx, "funding.export", "funding_interest", "", nil, map[string]any{"rows": len(rows), "filters": r.URL.RawQuery})
	})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="funding-interests-%s.csv"`, time.Now().In(sast).Format("2006-01-02")))
	w.Header().Set("Cache-Control", "no-store")
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"Reference", "Business", "Industry", "Requested amount (ZAR)", "Funding type", "Purpose", "Timeframe", "Preferred term (months)",
		"Status", "Review permission", "Contact name", "Contact email", "Contact phone", "Registered", "Updated"})
	for _, i := range rows {
		term := ""
		if i.PreferredTermMonths != nil {
			term = strconv.Itoa(*i.PreferredTermMonths)
		}
		_ = cw.Write([]string{i.Reference, safeCell(i.BusinessName), safeCell(deref(i.Industry)), fmt.Sprintf("%d.%02d", i.RequestedAmountCents/100, i.RequestedAmountCents%100),
			i.FundingType, i.FundingPurpose, i.DesiredTimeframe, term, i.Status, strconv.FormatBool(i.ReviewPermission), safeCell(i.ContactName),
			safeCell(i.ContactEmail), safeCell(deref(i.ContactPhone)), i.CreatedAt.In(sast).Format("2006-01-02"), i.UpdatedAt.In(sast).Format("2006-01-02")})
	}
	cw.Flush()
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// safeCell stops a spreadsheet treating text a business typed as a formula.
func safeCell(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}

func (h *Handler) adminInterest(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*AdminInterest, error) {
		id, err := web.ID(r, "interestID")
		if err != nil {
			return nil, err
		}
		in, err := database.One[AdminInterest](tx.Query(ctx, `SELECT `+adminInterestCols+` WHERE i.id = $1`, id))
		if err != nil {
			return nil, err
		}
		in.derive()
		if in.Events, err = events(ctx, tx, id, true); err != nil {
			return nil, err
		}
		// The summary is read only while the business's permission is current, and each reading
		// is recorded where the business can see it.
		switch {
		case !in.ReviewPermission:
			in.SummaryNote = "The business has not given permission to review a financial summary."
		default:
			var granted bool
			if err := tx.QueryRow(ctx, `SELECT coalesce((SELECT r.status = 'granted' FROM permission_records r JOIN processing_purposes pp ON pp.id = r.purpose_id
				WHERE pp.code = 'funding_review' AND r.business_id = $1 ORDER BY r.seq DESC LIMIT 1), false)`, in.BusinessID).Scan(&granted); err != nil {
				return nil, err
			}
			if !granted {
				in.SummaryNote = "The business's permission to review a financial summary is no longer current."
				break
			}
			var raw []byte
			if err := tx.QueryRow(ctx, `SELECT health_snapshot FROM funding_interests WHERE id = $1`, id).Scan(&raw); err != nil {
				return nil, err
			}
			if raw != nil {
				in.Summary = &ReviewSummary{}
				if err := json.Unmarshal(raw, in.Summary); err != nil {
					return nil, err
				}
				if err := audit.Platform(ctx, tx, "funding.view_summary", "funding_interest", id.String(), &in.BusinessID, map[string]string{"reference": in.Reference}); err != nil {
					return nil, err
				}
			}
		}
		return &in, nil
	})
}

// StatusInput moves an interest on, with an optional message to the business.
type StatusInput struct {
	Status string `json:"status"`
	Note   string `json:"note"`
}

func (in *StatusInput) Validate() map[string]string {
	in.Note = strings.TrimSpace(in.Note)
	v := validate.V{}
	v.OneOf("status", in.Status, Submitted, UnderReview, AwaitingInformation, OpportunityIdentified, ApplicationAvailable, ApplicationSubmitted, Closed)
	v.MaxLen("note", in.Note, 2000)
	if in.Status == AwaitingInformation && in.Note == "" {
		v.Add("note", "say what information is needed")
	}
	return v.Result()
}

// SetStatus changes an interest's status and tells the person who registered it, in the app and
// by email, once the change is saved.
func (s *Service) SetStatus(ctx context.Context, id uuid.UUID, in StatusInput) (*AdminInterest, error) {
	p := authz.From(ctx)
	if p == nil {
		return nil, httpx.Unauthorized
	}
	var out AdminInterest
	var submitter uuid.UUID
	err := s.db.Tx(ctx, p.Scope(), func(tx pgx.Tx) error {
		var cur string
		if err := tx.QueryRow(ctx, `SELECT status, submitted_by FROM funding_interests WHERE id = $1 FOR UPDATE`, id).Scan(&cur, &submitter); err != nil {
			return err
		}
		if cur == WithdrawnStatus {
			return httpx.Conflict("interest_withdrawn", "the business withdrew this interest")
		}
		if cur == in.Status && in.Note == "" {
			return httpx.Conflict("no_change", "the interest is already %s", strings.ToLower(statusLabels[cur]))
		}
		if _, err := tx.Exec(ctx, `UPDATE funding_interests SET status = $2 WHERE id = $1`, id, in.Status); err != nil {
			return err
		}
		var err error
		if out, err = database.One[AdminInterest](tx.Query(ctx, `SELECT `+adminInterestCols+` WHERE i.id = $1`, id)); err != nil {
			return err
		}
		out.derive()
		if err := addEvent(ctx, tx, out.BusinessID, id, in.Status, in.Note, &p.UserID, "platform"); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO notifications (business_id, user_id, kind, title, body, link, entity_type, entity_id)
			SELECT $1, $2, 'funding.status', $3, $4, '/funding', 'funding_interest', $5
			WHERE EXISTS (SELECT 1 FROM business_members m WHERE m.business_id = $1 AND m.user_id = $2 AND m.status = 'active')`,
			out.BusinessID, submitter, "Funding interest "+out.Reference+": "+strings.ToLower(out.StatusLabel), nullIfEmpty(in.Note), id); err != nil {
			return err
		}
		return audit.Platform(ctx, tx, "funding.status", "funding_interest", id.String(), &out.BusinessID, map[string]string{"from": cur, "to": in.Status})
	})
	if err != nil {
		return nil, err
	}
	e := mailer.Email{Site: s.cfg.PublicURL, Footer: "Sent to " + out.ContactEmail + " because this address is the contact for a funding interest."}
	e.Eyebrow = "Funding interest " + out.Reference
	e.Title = "Your funding interest is " + strings.ToLower(out.StatusLabel)
	e.Lead = []string{"Hello " + out.ContactName + ", the status of your funding interest has changed."}
	if in.Note != "" {
		e.Lead = append(e.Lead, in.Note)
	}
	e.Panels = []mailer.Panel{{Rows: []mailer.Row{{Label: "Reference", Value: out.Reference, Mono: true}, {Label: "Status", Value: out.StatusLabel}}}}
	e.Button = &mailer.Button{Label: "View funding interest", URL: s.cfg.PublicURL + "/funding"}
	s.send(ctx, e.Message(out.ContactEmail, "Funding interest "+out.Reference+" update"))
	return &out, nil
}

func nullIfEmpty(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

func (h *Handler) adminSetStatus(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "interestID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var in StatusInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	out, err := h.svc.SetStatus(r.Context(), id, in)
	httpx.Respond(w, r, 200, out, err)
}

// ---- providers ---------------------------------------------------------------------------------

// Provider is a financial institution, kept by the platform.
type Provider struct {
	ID                  uuid.UUID       `json:"id" db:"id"`
	Name                string          `json:"name" db:"name"`
	ProviderType        string          `json:"provider_type" db:"provider_type"`
	RegistrationNumber  *string         `json:"registration_number" db:"registration_number"`
	RegulatoryStatus    *string         `json:"regulatory_status" db:"regulatory_status"`
	RegulatoryReference *string         `json:"regulatory_reference" db:"regulatory_reference"`
	Website             *string         `json:"website" db:"website"`
	Contact             json.RawMessage `json:"contact" db:"contact"`
	IntegrationStatus   string          `json:"integration_status" db:"integration_status"`
	VerificationStatus  string          `json:"verification_status" db:"verification_status"`
	VerifiedBy          *string         `json:"verified_by" db:"verified_by"`
	VerifiedAt          *time.Time      `json:"verified_at" db:"verified_at"`
	SharingStatus       string          `json:"sharing_status" db:"sharing_status"`
	SharingRequestedBy  *string         `json:"sharing_requested_by" db:"sharing_requested_by"`
	SharingApprovedBy   *string         `json:"sharing_approved_by" db:"sharing_approved_by"`
	Active              bool            `json:"active" db:"active"`
	Notes               string          `json:"notes" db:"notes"`
	Opportunities       int             `json:"opportunities" db:"opportunities"`
	CreatedAt           time.Time       `json:"created_at" db:"created_at"`
	UpdatedAt           time.Time       `json:"updated_at" db:"updated_at"`
}

const providerCols = `p.id, p.name, p.provider_type, p.registration_number, p.regulatory_status, p.regulatory_reference, p.website, p.contact,
	p.integration_status, p.verification_status, v.full_name AS verified_by, p.verified_at, p.sharing_status, rq.full_name AS sharing_requested_by,
	ap.full_name AS sharing_approved_by, p.active, p.notes, (SELECT count(*) FROM funding_opportunities o WHERE o.provider_id = p.id)::int AS opportunities,
	p.created_at, p.updated_at FROM funding_providers p LEFT JOIN users v ON v.id = p.verified_by
	LEFT JOIN users rq ON rq.id = p.sharing_requested_by LEFT JOIN users ap ON ap.id = p.sharing_approved_by`

var ProviderTypes = []string{"commercial_bank", "registered_credit_provider", "development_finance_institution", "asset_finance", "invoice_finance", "other_financial_services_provider"}

func providerByID(ctx context.Context, q database.Querier, id uuid.UUID) (*Provider, error) {
	p, err := database.One[Provider](q.Query(ctx, `SELECT `+providerCols+` WHERE p.id = $1`, id))
	return &p, err
}

func (h *Handler) adminProviders(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Provider], error) {
		rows, err := database.Collect[Provider](tx.Query(ctx, `SELECT `+providerCols+` ORDER BY p.name`))
		return httpx.List[Provider]{Data: rows}, err
	})
}

// ProviderInput is a provider's details. Verification and sharing have their own actions.
type ProviderInput struct {
	Name               string          `json:"name"`
	ProviderType       string          `json:"provider_type"`
	RegistrationNumber string          `json:"registration_number"`
	Website            string          `json:"website"`
	Contact            json.RawMessage `json:"contact"`
	IntegrationStatus  string          `json:"integration_status"`
	Active             *bool           `json:"active"`
	Notes              string          `json:"notes"`
}

func (in *ProviderInput) Validate() map[string]string {
	in.Name, in.RegistrationNumber, in.Website, in.Notes = strings.TrimSpace(in.Name), strings.TrimSpace(in.RegistrationNumber), strings.TrimSpace(in.Website), strings.TrimSpace(in.Notes)
	if in.IntegrationStatus == "" {
		in.IntegrationStatus = "none"
	}
	if len(in.Contact) == 0 || string(in.Contact) == "null" {
		in.Contact = json.RawMessage("{}")
	}
	v := validate.V{}
	v.Required("name", in.Name)
	v.MaxLen("name", in.Name, 200)
	v.OneOf("provider_type", in.ProviderType, ProviderTypes...)
	v.OneOf("integration_status", in.IntegrationStatus, "none", "document_sharing", "api", "embedded")
	if in.Website != "" && !strings.HasPrefix(in.Website, "https://") {
		v.Add("website", "an https:// address")
	}
	var obj map[string]any
	if json.Unmarshal(in.Contact, &obj) != nil {
		v.Add("contact", "an object of contact details")
	}
	v.MaxLen("notes", in.Notes, 4000)
	return v.Result()
}

func (h *Handler) adminCreateProvider(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ProviderInput) (*Provider, error) {
		active := in.Active == nil || *in.Active
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO funding_providers (name, provider_type, registration_number, website, contact, integration_status, active, notes, created_by)
			VALUES ($1,$2,nullif($3,''),nullif($4,''),$5,$6,$7,$8,$9) RETURNING id`, in.Name, in.ProviderType, in.RegistrationNumber, in.Website, in.Contact,
			in.IntegrationStatus, active, in.Notes, p.UserID).Scan(&id); err != nil {
			return nil, err
		}
		if err := audit.Platform(ctx, tx, "funding.provider.create", "funding_provider", id.String(), nil, map[string]string{"name": in.Name}); err != nil {
			return nil, err
		}
		return providerByID(ctx, tx, id)
	})
}

func (h *Handler) adminUpdateProvider(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ProviderInput) (*Provider, error) {
		id, err := web.ID(r, "providerID")
		if err != nil {
			return nil, err
		}
		active := in.Active == nil || *in.Active
		tag, err := tx.Exec(ctx, `UPDATE funding_providers SET name = $2, provider_type = $3, registration_number = nullif($4,''), website = nullif($5,''),
			contact = $6, integration_status = $7, active = $8, notes = $9 WHERE id = $1`, id, in.Name, in.ProviderType, in.RegistrationNumber, in.Website,
			in.Contact, in.IntegrationStatus, active, in.Notes)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, httpx.NotFound("provider")
		}
		if err := audit.Platform(ctx, tx, "funding.provider.update", "funding_provider", id.String(), nil, map[string]any{"active": active}); err != nil {
			return nil, err
		}
		return providerByID(ctx, tx, id)
	})
}

// VerifyInput records the regulatory check: the register checked and the reference found there.
type VerifyInput struct {
	RegulatoryStatus    string `json:"regulatory_status"`
	RegulatoryReference string `json:"regulatory_reference"`
}

func (in *VerifyInput) Validate() map[string]string {
	in.RegulatoryStatus, in.RegulatoryReference = strings.TrimSpace(in.RegulatoryStatus), strings.TrimSpace(in.RegulatoryReference)
	v := validate.V{}
	v.Required("regulatory_status", in.RegulatoryStatus)
	v.Required("regulatory_reference", in.RegulatoryReference)
	v.MaxLen("regulatory_status", in.RegulatoryStatus, 200)
	v.MaxLen("regulatory_reference", in.RegulatoryReference, 200)
	return v.Result()
}

func (h *Handler) adminVerifyProvider(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in VerifyInput) (*Provider, error) {
		id, err := web.ID(r, "providerID")
		if err != nil {
			return nil, err
		}
		tag, err := tx.Exec(ctx, `UPDATE funding_providers SET regulatory_status = $2, regulatory_reference = $3, verification_status = 'verified',
			verified_by = $4, verified_at = now() WHERE id = $1`, id, in.RegulatoryStatus, in.RegulatoryReference, p.UserID)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, httpx.NotFound("provider")
		}
		if err := audit.Platform(ctx, tx, "funding.provider.verify", "funding_provider", id.String(), nil, in); err != nil {
			return nil, err
		}
		return providerByID(ctx, tx, id)
	})
}

// SuspendInput takes a provider's verification away; sharing is disabled and its published
// opportunities come down (both by trigger).
type SuspendInput struct {
	Reason string `json:"reason"`
}

func (in *SuspendInput) Validate() map[string]string {
	in.Reason = strings.TrimSpace(in.Reason)
	v := validate.V{}
	v.Required("reason", in.Reason)
	return v.Result()
}

func (h *Handler) adminSuspendProvider(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in SuspendInput) (*Provider, error) {
		id, err := web.ID(r, "providerID")
		if err != nil {
			return nil, err
		}
		// A trigger disables sharing and moves published opportunities back to awaiting_verification.
		tag, err := tx.Exec(ctx, `UPDATE funding_providers SET verification_status = 'suspended' WHERE id = $1`, id)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, httpx.NotFound("provider")
		}
		if err := audit.Platform(ctx, tx, "funding.provider.suspend", "funding_provider", id.String(), nil, in); err != nil {
			return nil, err
		}
		return providerByID(ctx, tx, id)
	})
}

// SharingInput asks for, approves or turns off sharing with a provider. Approval must come
// from a different administrator from the one who asked.
type SharingInput struct {
	Action string `json:"action"`
}

func (in *SharingInput) Validate() map[string]string {
	v := validate.V{}
	v.OneOf("action", in.Action, "request", "approve", "disable")
	return v.Result()
}

func (h *Handler) adminSharing(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in SharingInput) (*Provider, error) {
		id, err := web.ID(r, "providerID")
		if err != nil {
			return nil, err
		}
		var verification, sharing string
		var requester *uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT verification_status, sharing_status, sharing_requested_by FROM funding_providers WHERE id = $1 FOR UPDATE`, id).
			Scan(&verification, &sharing, &requester); err != nil {
			return nil, err
		}
		switch in.Action {
		case "request":
			if verification != "verified" {
				return nil, httpx.Conflict("not_verified", "verify the provider's regulatory status first")
			}
			if sharing != "disabled" {
				return nil, httpx.Conflict("sharing_"+sharing, "sharing is already %s", strings.ReplaceAll(sharing, "_", " "))
			}
			_, err = tx.Exec(ctx, `UPDATE funding_providers SET sharing_status = 'pending_approval', sharing_requested_by = $2, sharing_requested_at = now() WHERE id = $1`, id, p.UserID)
		case "approve":
			if sharing != "pending_approval" {
				return nil, httpx.Conflict("not_pending", "nobody has asked to turn on sharing with this provider")
			}
			if requester != nil && *requester == p.UserID {
				return nil, httpx.E(http.StatusForbidden, "same_approver", "a different administrator must approve sharing you asked for")
			}
			_, err = tx.Exec(ctx, `UPDATE funding_providers SET sharing_status = 'approved', sharing_approved_by = $2, sharing_approved_at = now() WHERE id = $1`, id, p.UserID)
		case "disable":
			_, err = tx.Exec(ctx, `UPDATE funding_providers SET sharing_status = 'disabled', sharing_requested_by = NULL, sharing_requested_at = NULL,
				sharing_approved_by = NULL, sharing_approved_at = NULL WHERE id = $1`, id)
		}
		if err != nil {
			return nil, err
		}
		if err := audit.Platform(ctx, tx, "funding.provider.sharing_"+in.Action, "funding_provider", id.String(), nil, nil); err != nil {
			return nil, err
		}
		return providerByID(ctx, tx, id)
	})
}

// ---- opportunities ------------------------------------------------------------------------------

func opportunityByID(ctx context.Context, q database.Querier, id uuid.UUID) (*Opportunity, error) {
	o, err := database.One[Opportunity](q.Query(ctx, `SELECT `+opportunityCols+` WHERE o.id = $1`, id))
	return &o, err
}

func (h *Handler) adminOpportunities(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Opportunity], error) {
		rows, err := database.Collect[Opportunity](tx.Query(ctx, `SELECT `+opportunityCols+` ORDER BY o.updated_at DESC`))
		return httpx.List[Opportunity]{Data: rows}, err
	})
}

var OpportunityTypes = []string{"business_loan", "asset_finance", "invoice_finance", "purchase_order_finance", "equity_investment", "other"}

// OpportunityInput is an opportunity's details. Publishing is its own action.
type OpportunityInput struct {
	ProviderID        *uuid.UUID `json:"provider_id"`
	Title             string     `json:"title"`
	Description       string     `json:"description"`
	FundingType       string     `json:"funding_type"`
	MinAmountCents    *int64     `json:"min_amount_cents"`
	MaxAmountCents    *int64     `json:"max_amount_cents"`
	Eligibility       []string   `json:"eligibility"`
	InterestRateInfo  string     `json:"interest_rate_info"`
	FeesInfo          string     `json:"fees_info"`
	RepaymentInfo     string     `json:"repayment_info"`
	ApplicationURL    string     `json:"application_url"`
	ApplicationMethod string     `json:"application_method"`
	StartDate         *web.Date  `json:"start_date"`
	EndDate           *web.Date  `json:"end_date"`
}

func (in *OpportunityInput) Validate() map[string]string {
	in.Title, in.Description, in.ApplicationURL = strings.TrimSpace(in.Title), strings.TrimSpace(in.Description), strings.TrimSpace(in.ApplicationURL)
	if in.ApplicationMethod == "" {
		in.ApplicationMethod = "external_link"
	}
	if in.Eligibility == nil {
		in.Eligibility = []string{}
	}
	v := validate.V{}
	v.Required("title", in.Title)
	v.Required("description", in.Description)
	v.OneOf("funding_type", in.FundingType, OpportunityTypes...)
	v.OneOf("application_method", in.ApplicationMethod, "external_link", "document_sharing", "api", "embedded")
	if in.MinAmountCents != nil && *in.MinAmountCents <= 0 {
		v.Add("min_amount_cents", "more than zero")
	}
	if in.MaxAmountCents != nil && in.MinAmountCents != nil && *in.MaxAmountCents < *in.MinAmountCents {
		v.Add("max_amount_cents", "at least the minimum")
	}
	if in.ApplicationURL != "" && !strings.HasPrefix(in.ApplicationURL, "https://") {
		v.Add("application_url", "an https:// address")
	}
	if in.StartDate != nil && in.EndDate != nil && in.EndDate.Before(in.StartDate.Time) {
		v.Add("end_date", "on or after the start date")
	}
	return v.Result()
}

func (h *Handler) adminCreateOpportunity(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in OpportunityInput) (*Opportunity, error) {
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO funding_opportunities (provider_id, title, description, funding_type, min_amount_cents, max_amount_cents, eligibility,
			interest_rate_info, fees_info, repayment_info, application_url, application_method, start_date, end_date, created_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,nullif($11,''),$12,$13,$14,$15) RETURNING id`, in.ProviderID, in.Title, in.Description, in.FundingType,
			in.MinAmountCents, in.MaxAmountCents, in.Eligibility, in.InterestRateInfo, in.FeesInfo, in.RepaymentInfo, in.ApplicationURL, in.ApplicationMethod,
			in.StartDate, in.EndDate, p.UserID).Scan(&id); err != nil {
			return nil, err
		}
		if err := audit.Platform(ctx, tx, "funding.opportunity.create", "funding_opportunity", id.String(), nil, map[string]string{"title": in.Title}); err != nil {
			return nil, err
		}
		return opportunityByID(ctx, tx, id)
	})
}

func (h *Handler) adminUpdateOpportunity(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in OpportunityInput) (*Opportunity, error) {
		id, err := web.ID(r, "opportunityID")
		if err != nil {
			return nil, err
		}
		tag, err := tx.Exec(ctx, `UPDATE funding_opportunities SET provider_id = $2, title = $3, description = $4, funding_type = $5, min_amount_cents = $6,
			max_amount_cents = $7, eligibility = $8, interest_rate_info = $9, fees_info = $10, repayment_info = $11, application_url = nullif($12,''),
			application_method = $13, start_date = $14, end_date = $15 WHERE id = $1`, id, in.ProviderID, in.Title, in.Description, in.FundingType,
			in.MinAmountCents, in.MaxAmountCents, in.Eligibility, in.InterestRateInfo, in.FeesInfo, in.RepaymentInfo, in.ApplicationURL, in.ApplicationMethod,
			in.StartDate, in.EndDate)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, httpx.NotFound("opportunity")
		}
		if err := audit.Platform(ctx, tx, "funding.opportunity.update", "funding_opportunity", id.String(), nil, map[string]string{"title": in.Title}); err != nil {
			return nil, err
		}
		return opportunityByID(ctx, tx, id)
	})
}

// OpportunityStatusInput moves an opportunity through draft, coming soon, published and so on.
type OpportunityStatusInput struct {
	Status string `json:"status"`
}

func (in *OpportunityStatusInput) Validate() map[string]string {
	v := validate.V{}
	v.OneOf("status", in.Status, "draft", "coming_soon", "awaiting_verification", "published", "expired", "withdrawn")
	return v.Result()
}

func (h *Handler) adminOpportunityStatus(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in OpportunityStatusInput) (*Opportunity, error) {
		id, err := web.ID(r, "opportunityID")
		if err != nil {
			return nil, err
		}
		if in.Status == "published" {
			var ok bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM funding_opportunities o JOIN funding_providers p ON p.id = o.provider_id
				WHERE o.id = $1 AND p.verification_status = 'verified' AND p.active)`, id).Scan(&ok); err != nil {
				return nil, err
			}
			if !ok {
				return nil, httpx.Conflict("provider_unverified", "only an opportunity from an active, verified provider can be published")
			}
		}
		tag, err := tx.Exec(ctx, `UPDATE funding_opportunities SET status = $2 WHERE id = $1`, id, in.Status)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			return nil, httpx.NotFound("opportunity")
		}
		if err := audit.Platform(ctx, tx, "funding.opportunity."+in.Status, "funding_opportunity", id.String(), nil, nil); err != nil {
			return nil, err
		}
		return opportunityByID(ctx, tx, id)
	})
}

// NotifyResult says how many people were emailed.
type NotifyResult struct {
	Sent int `json:"sent"`
}

// NotifyOpportunity emails the people whose latest decision on funding updates is granted. The
// email names the opportunity, never anyone's figures.
func (s *Service) NotifyOpportunity(ctx context.Context, id uuid.UUID) (*NotifyResult, error) {
	p := authz.From(ctx)
	if p == nil {
		return nil, httpx.Unauthorized
	}
	if !s.cfg.Features.On(config.FundingMarketplace) {
		return nil, featureDisabled("the funding marketplace")
	}
	type person struct{ Name, Email string }
	var people []person
	var o *Opportunity
	err := s.db.Tx(ctx, p.Scope(), func(tx pgx.Tx) error {
		var err error
		if o, err = opportunityByID(ctx, tx, id); err != nil {
			return err
		}
		if o.Status != "published" {
			return httpx.Conflict("not_published", "only a published opportunity can be announced")
		}
		rows, err := tx.Query(ctx, `SELECT u.full_name, u.email::text FROM (`+optedIn+`) x JOIN users u ON u.id = x.user_id WHERE x.status = 'granted'`)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var pp person
			if err := rows.Scan(&pp.Name, &pp.Email); err != nil {
				return err
			}
			people = append(people, pp)
		}
		if err := rows.Err(); err != nil {
			return err
		}
		return audit.Platform(ctx, tx, "funding.opportunity.notify", "funding_opportunity", id.String(), nil, map[string]int{"recipients": len(people)})
	})
	if err != nil {
		return nil, err
	}
	for _, pp := range people {
		e := mailer.Email{Site: s.cfg.PublicURL, Footer: "Sent to " + pp.Email + " because you asked for funding opportunity updates. Turn them off in Settings, Privacy and data permissions."}
		e.Eyebrow = "Funding opportunities"
		e.Title = o.Title
		e.Lead = []string{"Hello " + pp.Name + ", a new funding opportunity is available in Mind your Business.", o.Description}
		e.Body = []string{"Reading about an opportunity shares nothing about your business. Nothing is sent to a funder without your specific authorisation."}
		e.Button = &mailer.Button{Label: "View funding opportunities", URL: s.cfg.PublicURL + "/funding"}
		s.send(ctx, e.Message(pp.Email, "New funding opportunity available"))
	}
	return &NotifyResult{Sent: len(people)}, nil
}

func (h *Handler) adminNotifyOpportunity(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "opportunityID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	out, err := h.svc.NotifyOpportunity(r.Context(), id)
	httpx.Respond(w, r, 200, out, err)
}

// AdminDisclosure is a disclosure log entry with its business.
type AdminDisclosure struct {
	DisclosureLog
	BusinessName string `json:"business_name" db:"business_name"`
}

func (h *Handler) adminDisclosures(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[AdminDisclosure], error) {
		rows, err := database.Collect[AdminDisclosure](tx.Query(ctx, `SELECT coalesce(b.trading_name, b.legal_name) AS business_name, `+strings.Replace(logCols, "FROM data_disclosure_logs l",
			"FROM data_disclosure_logs l JOIN businesses b ON b.id = l.business_id", 1)+` ORDER BY l.disclosed_at DESC LIMIT 500`))
		return httpx.List[AdminDisclosure]{Data: rows}, err
	})
}
