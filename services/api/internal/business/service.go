// Package business is tenancy: businesses, members, invitations, configurable role grants and
// the middleware that resolves the caller's role in the business named by the URL.
package business

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/crypto"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/mailer"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
)

type Service struct {
	db   *database.DB
	cfg  config.Config
	mail mailer.Mailer
}

func NewService(db *database.DB, cfg config.Config, mail mailer.Mailer) *Service {
	return &Service{db: db, cfg: cfg, mail: mail}
}

// Settings are the business rules an owner can change. Defaults live here, not in code paths.
type Settings struct {
	POApprovalThresholdCents int64 `json:"po_approval_threshold_cents"`
	DefaultPaymentTermsDays  int   `json:"default_payment_terms_days"`
	BankMatchWindowDays      int   `json:"bank_match_window_days"`
	LowCashThresholdCents    int64 `json:"low_cash_threshold_cents"`
}

func DefaultSettings() Settings {
	return Settings{POApprovalThresholdCents: 500000, DefaultPaymentTermsDays: 30, BankMatchWindowDays: 7, LowCashThresholdCents: 1000000}
}

// LoadSettings reads the business settings with defaults filled in.
func LoadSettings(ctx context.Context, q database.Querier) (Settings, error) {
	s := DefaultSettings()
	var raw []byte
	if err := q.QueryRow(ctx, `SELECT settings FROM businesses WHERE id = app_business_id()`).Scan(&raw); err != nil {
		return s, err
	}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, &s); err != nil {
			return s, err
		}
	}
	return s, nil
}

type Business struct {
	ID                    uuid.UUID `json:"id" db:"id"`
	Slug                  string    `json:"slug" db:"slug"`
	LegalName             string    `json:"legal_name" db:"legal_name"`
	TradingName           *string   `json:"trading_name" db:"trading_name"`
	RegistrationNumber    *string   `json:"registration_number" db:"registration_number"`
	VATNumber             *string   `json:"vat_number" db:"vat_number"`
	VATRegistered         bool      `json:"vat_registered" db:"vat_registered"`
	BaseCurrency          string    `json:"base_currency" db:"base_currency"`
	FinancialYearEndMonth int       `json:"financial_year_end_month" db:"financial_year_end_month"`
	Industry              *string   `json:"industry" db:"industry"`
	Email                 *string   `json:"email" db:"email"`
	Phone                 *string   `json:"phone" db:"phone"`
	Address               *string   `json:"address" db:"address"`
	Settings              Settings  `json:"settings" db:"-"`
	RawSettings           []byte    `json:"-" db:"settings"`
	CreatedAt             time.Time `json:"created_at" db:"created_at"`
	Role                  string    `json:"role" db:"role"`
	Permissions           []string  `json:"permissions" db:"-"`
	Plan                  *string   `json:"plan" db:"plan"`
	PlanStatus            *string   `json:"plan_status" db:"plan_status"`
	// A suspended business is closed to its members until the platform reactivates it, usually
	// for non-payment. Its members still see the business and how to pay.
	SuspendedAt     *time.Time `json:"suspended_at" db:"suspended_at"`
	SuspendedReason *string    `json:"suspended_reason" db:"suspended_reason"`
}

func (b *Business) fill() {
	b.Settings = DefaultSettings()
	if len(b.RawSettings) > 0 {
		_ = json.Unmarshal(b.RawSettings, &b.Settings)
	}
}

const businessSelect = `
	SELECT b.id, b.slug, b.legal_name, b.trading_name, b.registration_number, b.vat_number, b.vat_registered, b.base_currency,
	       b.financial_year_end_month, b.industry, b.email, b.phone, b.address, b.settings, b.created_at,
	       b.suspended_at, b.suspended_reason, coalesce(m.role, '') AS role, s.plan, s.status AS plan_status
	FROM businesses b
	LEFT JOIN business_members m ON m.business_id = b.id AND m.user_id = app_user_id()
	LEFT JOIN subscriptions s ON s.business_id = b.id`

type CreateInput struct {
	LegalName             string  `json:"legal_name"`
	TradingName           *string `json:"trading_name"`
	RegistrationNumber    *string `json:"registration_number"`
	VATRegistered         bool    `json:"vat_registered"`
	VATNumber             *string `json:"vat_number"`
	FinancialYearEndMonth int     `json:"financial_year_end_month"`
	Industry              *string `json:"industry"`
	Email                 *string `json:"email"`
	Phone                 *string `json:"phone"`
	Address               *string `json:"address"`
}

func (in *CreateInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("legal_name", in.LegalName)
	v.MaxLen("legal_name", in.LegalName, 200)
	if in.FinancialYearEndMonth == 0 {
		in.FinancialYearEndMonth = 2
	}
	if in.FinancialYearEndMonth < 1 || in.FinancialYearEndMonth > 12 {
		v.Add("financial_year_end_month", "must be 1 to 12")
	}
	if in.VATRegistered {
		if in.VATNumber == nil || *in.VATNumber == "" {
			v.Add("vat_number", "is required for a VAT-registered business")
		} else {
			v.VATNumber("vat_number", *in.VATNumber)
		}
	}
	if in.Email != nil {
		v.Email("email", *in.Email)
	}
	return v.Result()
}

// Create sets up a business ready to trade: owner membership, role grants, the default chart
// of accounts, VAT rates, the current accounting period and a trial subscription.
func (s *Service) Create(ctx context.Context, p *authz.Principal, in CreateInput) (*Business, error) {
	id := uuid.New()
	scope := database.Scope{BusinessID: id, UserID: p.UserID}
	ctx = authz.With(ctx, &authz.Principal{UserID: p.UserID, SessionID: p.SessionID, Email: p.Email, BusinessID: id, Role: "owner"})
	var out *Business
	err := s.db.Tx(ctx, scope, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `
			INSERT INTO businesses (id, legal_name, trading_name, registration_number, vat_number, vat_registered,
			                        financial_year_end_month, industry, email, phone, address, settings, created_by, slug)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
			id, strings.TrimSpace(in.LegalName), in.TradingName, in.RegistrationNumber, in.VATNumber, in.VATRegistered,
			in.FinancialYearEndMonth, in.Industry, in.Email, in.Phone, in.Address, mustJSON(DefaultSettings()), p.UserID, placeholderSlug(id)); err != nil {
			return err
		}
		name := in.LegalName
		if in.TradingName != nil && strings.TrimSpace(*in.TradingName) != "" {
			name = *in.TradingName
		}
		if _, err := claimSlug(ctx, tx, id, Slugify(name)); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO business_members (business_id, user_id, role) VALUES ($1,$2,'owner')`, id, p.UserID); err != nil {
			return err
		}
		batch := &pgx.Batch{}
		for role, perms := range authz.Defaults() {
			if role == "owner" {
				continue
			}
			for _, perm := range perms {
				batch.Queue(`INSERT INTO role_permissions (business_id, role, permission) VALUES ($1,$2,$3)`, id, role, string(perm))
			}
		}
		for _, a := range ledger.DefaultChart {
			batch.Queue(`INSERT INTO accounts (business_id, code, name, type, subtype, system_key, cost_behaviour) VALUES ($1,$2,$3,$4,$5,nullif($6,''),nullif($7,''))`,
				id, a.Code, a.Name, a.Type, a.Subtype, a.SystemKey, a.CostBehaviour)
		}
		for _, t := range []struct {
			code, name, kind string
			bp               int
		}{{"STD", "Standard rate 15%", "standard", 1500}, {"ZERO", "Zero rated", "zero", 0}, {"EXEMPT", "Exempt", "exempt", 0}, {"NONE", "No VAT", "no_vat", 0}} {
			batch.Queue(`INSERT INTO tax_rates (business_id, code, name, kind, rate_bp) VALUES ($1,$2,$3,$4,$5)`, id, t.code, t.name, t.kind, t.bp)
		}
		for i, st := range DefaultPipeline {
			batch.Queue(`INSERT INTO pipeline_stages (business_id, name, position, outcome) VALUES ($1,$2,$3,$4)`, id, st[0], i+1, st[1])
		}
		batch.Queue(`INSERT INTO subscriptions (business_id, plan, status, trial_ends_at) VALUES ($1,'essential','trialing', now() + interval '30 days')`, id)
		if err := tx.SendBatch(ctx, batch).Close(); err != nil {
			return err
		}
		if err := audit.Record(ctx, tx, "business.create", "business", id.String(), nil, in); err != nil {
			return err
		}
		b, err := s.get(ctx, tx, id)
		out = b
		return err
	})
	return out, err
}

// DefaultPipeline is the sales pipeline a new business starts with: name and outcome.
var DefaultPipeline = [][2]string{{"New", "open"}, {"Contacted", "open"}, {"Qualified", "open"}, {"Quote sent", "open"}, {"Won", "won"}, {"Lost", "lost"}}

func mustJSON(v any) []byte {
	b, _ := json.Marshal(v)
	return b
}

func (s *Service) get(ctx context.Context, tx pgx.Tx, id uuid.UUID) (*Business, error) {
	b, err := database.One[Business](tx.Query(ctx, businessSelect+` WHERE b.id = $1`, id))
	if database.NotFound(err) {
		return nil, httpx.NotFound("business")
	}
	if err != nil {
		return nil, err
	}
	b.fill()
	return &b, nil
}

func (s *Service) List(ctx context.Context, p *authz.Principal) ([]Business, error) {
	var out []Business
	err := s.db.Tx(ctx, database.Scope{UserID: p.UserID}, func(tx pgx.Tx) error {
		var err error
		out, err = database.Collect[Business](tx.Query(ctx, businessSelect+` WHERE m.user_id = app_user_id() AND m.status = 'active' ORDER BY b.legal_name`))
		for i := range out {
			out[i].fill()
		}
		return err
	})
	return out, err
}

// ---- membership middleware -------------------------------------------------------------------

// Membership resolves {businessID}, an id or a slug, to the caller's role and permissions. A
// slug is looked up only among the caller's own businesses. A business the caller does not belong
// to answers 404, not 403, so neither ids nor slugs can be probed.
func (s *Service) Membership(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := authz.From(r.Context())
		if p == nil {
			httpx.Fail(w, r, httpx.NotFound("business"))
			return
		}
		bid, err := s.resolve(r.Context(), p, chi.URLParam(r, "businessID"))
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		scoped := *p
		scoped.BusinessID = bid
		scoped.Permissions = map[authz.Permission]bool{}
		err = s.db.Tx(r.Context(), scoped.Scope(), func(tx pgx.Tx) error {
			var status string
			if err := tx.QueryRow(r.Context(), `SELECT role, status FROM business_members WHERE business_id = $1 AND user_id = $2`, bid, p.UserID).
				Scan(&scoped.Role, &status); err != nil {
				if database.NotFound(err) {
					return httpx.NotFound("business")
				}
				return err
			}
			if status != "active" {
				return httpx.Forbidden("your access to this business is suspended")
			}
			var reason *string
			if err := tx.QueryRow(r.Context(), `SELECT suspended_reason FROM businesses WHERE id = $1 AND suspended_at IS NOT NULL`, bid).
				Scan(&reason); err == nil && !openWhileSuspended(r) {
				return ErrSuspended(reason)
			} else if err != nil && !database.NotFound(err) {
				return err
			}
			rows, err := tx.Query(r.Context(), `SELECT permission FROM role_permissions WHERE role = $1`, scoped.Role)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				var perm string
				if err := rows.Scan(&perm); err != nil {
					return err
				}
				scoped.Permissions[authz.Permission(perm)] = true
			}
			return rows.Err()
		})
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		next.ServeHTTP(w, r.WithContext(authz.With(r.Context(), &scoped)))
	})
}

// openWhileSuspended are the reads a member of a suspended business still needs: the business
// itself, its subscription with the payment details, and notifications.
func openWhileSuspended(r *http.Request) bool {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		return false
	}
	rest := strings.TrimPrefix(r.URL.Path, "/api/v1/businesses/"+chi.URLParam(r, "businessID"))
	return rest == "" || rest == "/" || rest == "/subscription" || rest == "/notifications"
}

// ErrSuspended is what members of a suspended business get for everything else.
func ErrSuspended(reason *string) error {
	msg := "this business is suspended"
	if reason != nil && *reason != "" {
		msg += ": " + *reason
	}
	return httpx.E(http.StatusForbidden, "business_suspended", "%s; pay the outstanding subscription or contact support to restore access", msg)
}

func (s *Service) resolve(ctx context.Context, p *authz.Principal, ref string) (uuid.UUID, error) {
	if id, err := uuid.Parse(ref); err == nil {
		return id, nil
	}
	ref = strings.ToLower(ref)
	if !ValidSlug(ref) {
		return uuid.Nil, httpx.NotFound("business")
	}
	var id uuid.UUID
	err := s.db.Tx(ctx, database.Scope{UserID: p.UserID}, func(tx pgx.Tx) error {
		return tx.QueryRow(ctx, `SELECT b.id FROM businesses b JOIN business_members m ON m.business_id = b.id AND m.user_id = app_user_id()
			WHERE lower(b.slug) = $1`, ref).Scan(&id)
	})
	if database.NotFound(err) {
		return uuid.Nil, httpx.NotFound("business")
	}
	return id, err
}

// ---- invitations -----------------------------------------------------------------------------

// SendInvite emails an invitation link. The platform console uses it to invite on a business's behalf.
func (s *Service) SendInvite(ctx context.Context, email, businessName, inviter, token string) error {
	return s.sendInvite(ctx, email, businessName, inviter, token)
}

// InviteToken makes an invitation token for a business: the token to email and the secret to hash.
func InviteToken(businessID uuid.UUID) (token string, secret string) { return inviteToken(businessID) }

func (s *Service) sendInvite(ctx context.Context, email, businessName, inviter, token string) error {
	return s.mail.Send(ctx, mailer.Message{To: email, Subject: inviter + " invited you to " + businessName + " on Mind your Business",
		Text: inviter + " invited you to work on " + businessName + ".\n\nAccept within 7 days:\n" + s.cfg.PublicURL + "/accept-invite?token=" + url.QueryEscape(token)})
}

// inviteToken carries the business id so acceptance can set the tenant scope before looking
// the invitation up; only the hash of the secret part is stored.
func inviteToken(businessID uuid.UUID) (token string, secret string) {
	secret = crypto.Token(24)
	return businessID.String() + "." + secret, secret
}

func (s *Service) Accept(ctx context.Context, p *authz.Principal, token string) (*Business, error) {
	bidStr, secret, ok := strings.Cut(token, ".")
	bid, err := uuid.Parse(bidStr)
	if !ok || err != nil {
		return nil, httpx.BadRequest("invalid_invitation", "this invitation link is not valid")
	}
	ctx = authz.With(ctx, &authz.Principal{UserID: p.UserID, SessionID: p.SessionID, Email: p.Email, BusinessID: bid})
	var out *Business
	err = s.db.Tx(ctx, database.Scope{BusinessID: bid, UserID: p.UserID}, func(tx pgx.Tx) error {
		var id uuid.UUID
		var email, role string
		err := tx.QueryRow(ctx, `SELECT id, email, role FROM invitations
			WHERE token_hash = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() FOR UPDATE`, crypto.Hash(secret)).Scan(&id, &email, &role)
		if database.NotFound(err) {
			return httpx.BadRequest("invalid_invitation", "this invitation has expired, was revoked or was already used")
		}
		if err != nil {
			return err
		}
		if !strings.EqualFold(email, p.Email) {
			return httpx.Forbidden("this invitation was sent to a different email address; sign in with %s", email)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO business_members (business_id, user_id, role, invited_by)
			SELECT $1, $2, $3, created_by FROM invitations WHERE id = $4
			ON CONFLICT (business_id, user_id) DO UPDATE SET status = 'active'`, bid, p.UserID, role, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE invitations SET accepted_at = now() WHERE id = $1`, id); err != nil {
			return err
		}
		if err := audit.Record(ctx, tx, "member.joined", "member", p.UserID.String(), nil, map[string]string{"role": role}); err != nil {
			return err
		}
		out, err = s.get(ctx, tx, bid)
		return err
	})
	return out, err
}
