// Package console is the platform console: where the people who run Mind your Business see
// every business and account, follow memberships, give support and (through the billing
// package's admin routes, mounted beside these) record EFT payments.
//
// It sees account and billing data only. Its transactions carry the platform-admin flag, which
// opens a narrow set of policies (migration 00008) on businesses, members and invitations.
// Memberships, invoices and users are global tables. A business's books, customers, documents
// and every other table stay closed to it. Every action is written to platform_audit, and
// actions on a business are also written to that business's own audit log.
package console

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/billing"
	"github.com/wedeliver01/business-os/services/api/internal/business"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/crypto"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/mailer"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

// sast is South African time, which has no daylight saving. Billing dates are local dates.
var sast = time.FixedZone("SAST", 2*60*60)

func today() time.Time {
	y, m, d := time.Now().In(sast).Date()
	return time.Date(y, m, d, 0, 0, 0, 0, time.UTC)
}

type Handler struct {
	db   *database.DB
	cfg  config.Config
	biz  *business.Service
	mail mailer.Mailer
}

func NewHandler(db *database.DB, cfg config.Config, biz *business.Service, mail mailer.Mailer) *Handler {
	return &Handler{db: db, cfg: cfg, biz: biz, mail: mail}
}

// Gate lets platform admins through, and only on a session opened with the second factor.
func (h *Handler) Gate(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p := authz.From(r.Context())
		if p == nil {
			httpx.Fail(w, r, httpx.Unauthorized)
			return
		}
		if !p.PlatformAdmin {
			httpx.Fail(w, r, httpx.E(http.StatusForbidden, "not_platform_admin", "the platform console is for the people who run Mind your Business"))
			return
		}
		if !p.SecondFactor {
			var mfa bool
			if err := h.db.Pool.QueryRow(r.Context(), `SELECT mfa_enabled FROM users WHERE id = $1`, p.UserID).Scan(&mfa); err != nil {
				httpx.Fail(w, r, err)
				return
			}
			if !mfa {
				httpx.Fail(w, r, httpx.E(http.StatusForbidden, "mfa_required", "turn on two-step sign-in to use the platform console"))
			} else {
				httpx.Fail(w, r, httpx.E(http.StatusForbidden, "second_factor_required", "this sign-in did not use your authenticator code; sign out and sign in again"))
			}
			return
		}
		scoped := *p
		scoped.BusinessID = uuid.Nil
		scoped.Console = true
		next.ServeHTTP(w, r.WithContext(authz.With(r.Context(), &scoped)))
	})
}

// AdminRoutes are mounted under /admin behind Gate.
func (h *Handler) AdminRoutes(r chi.Router) {
	r.Get("/overview", h.overview)
	r.Get("/businesses", h.businesses)
	r.Get("/businesses/{businessID}", h.business)
	r.Post("/businesses/{businessID}/members", h.addMember)
	r.Patch("/businesses/{businessID}/members/{userID}", h.updateMember)
	r.Get("/users", h.users)
	r.Get("/users/{userID}", h.user)
	r.Post("/users/{userID}/sign-out", h.signOut)
	r.Post("/users/{userID}/unlock", h.unlock)
	r.Post("/users/{userID}/reset-mfa", h.resetMFA)
	r.Post("/users/{userID}/trial", h.extendTrial)
	r.Get("/admins", h.admins)
	r.Get("/audit", h.audit)
}

// record writes the console audit row and, for an action on a business, the business's own
// audit row, so its owner can see what support changed.
func record(ctx context.Context, tx pgx.Tx, p *authz.Principal, action, targetType, targetID string, biz *uuid.UUID, detail any) error {
	d, err := json.Marshal(detail)
	if err != nil {
		return err
	}
	if detail == nil {
		d = []byte("{}")
	}
	if _, err := tx.Exec(ctx, `INSERT INTO platform_audit (actor_user_id, actor_label, action, target_type, target_id, business_id, detail, ip)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, p.UserID, p.Email, action, targetType, targetID, biz, d, httpx.ClientIP(ctx)); err != nil {
		return err
	}
	if biz == nil {
		return nil
	}
	_, err = tx.Exec(ctx, `INSERT INTO audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after, request_id, ip)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, *biz, p.UserID, "support."+action, targetType, targetID, d, httpx.RequestID(ctx), httpx.ClientIP(ctx))
	return err
}

// ---- businesses ------------------------------------------------------------------------------

// BusinessRow is a business as the console lists it: account facts and the membership its
// access follows, no books. A business has full access while any active owner is a member; the
// row shows the owner whose membership lasts longest.
type BusinessRow struct {
	ID         uuid.UUID  `json:"id" db:"id"`
	Slug       string     `json:"slug" db:"slug"`
	Name       string     `json:"name" db:"name"`
	LegalName  string     `json:"legal_name" db:"legal_name"`
	Email      *string    `json:"email" db:"email"`
	OwnerID    *uuid.UUID `json:"owner_id" db:"owner_id"`
	OwnerName  *string    `json:"owner_name" db:"owner_name"`
	OwnerEmail *string    `json:"owner_email" db:"owner_email"`
	// That owner's membership: trialing, active, lifetime or lapsed (also when there is no owner).
	Membership string `json:"membership" db:"membership"`
	// When that membership's access ends. Null for lifetime.
	AccessUntil  *time.Time `json:"access_until" db:"access_until"`
	Access       string     `json:"access" db:"access"` // full | read_only
	Members      int        `json:"members" db:"members"`
	LastActiveAt *time.Time `json:"last_active_at" db:"last_active_at"`
	CreatedAt    time.Time  `json:"created_at" db:"created_at"`
	// Attention is a short note when the account needs someone to act, empty otherwise.
	Attention string `json:"attention" db:"-"`
}

var businessRowSelect = `
	SELECT b.id, b.slug, coalesce(b.trading_name, b.legal_name) AS name, b.legal_name, b.email,
	       o.id AS owner_id, o.full_name AS owner_name, o.email AS owner_email,
	       coalesce(o.membership, 'lapsed') AS membership, o.access_until,
	       CASE WHEN o.membership IN ('trialing','active','lifetime') THEN 'full' ELSE 'read_only' END AS access,
	       (SELECT count(*) FROM business_members m WHERE m.business_id = b.id AND m.status = 'active')::int AS members,
	       (SELECT max(u.last_login_at) FROM business_members m JOIN users u ON u.id = m.user_id WHERE m.business_id = b.id) AS last_active_at,
	       b.created_at
	FROM businesses b
	LEFT JOIN LATERAL (
	  SELECT u.id, u.full_name, u.email::text AS email, ` + billing.MembershipStatusSQL + ` AS membership, ` + billing.AccessUntilSQL + ` AS access_until
	  FROM business_members m JOIN users u ON u.id = m.user_id LEFT JOIN memberships ms ON ms.user_id = u.id
	  WHERE m.business_id = b.id AND m.role = 'owner' AND m.status = 'active'
	  ORDER BY ms.lifetime_since IS NOT NULL DESC, ` + billing.AccessUntilSQL + ` DESC NULLS LAST, m.created_at LIMIT 1) o ON true`

func (b *BusinessRow) fill(now time.Time) {
	switch {
	case b.OwnerID == nil:
		b.Attention = "No active owner"
	case b.Access == "read_only":
		b.Attention = "Read-only, membership ended"
	case b.AccessUntil != nil && b.AccessUntil.Before(now.Add(7*24*time.Hour)):
		days := int((b.AccessUntil.Sub(now) + 24*time.Hour - time.Nanosecond) / (24 * time.Hour))
		what := "Paid month"
		if b.Membership == billing.Trialing {
			what = "Trial"
		}
		b.Attention = fmt.Sprintf("%s ends in %d day%s", what, days, plural(days))
	}
}

func plural(n int) string {
	if n == 1 {
		return ""
	}
	return "s"
}

func fillAll(rows []BusinessRow) []BusinessRow {
	now := time.Now()
	for i := range rows {
		rows[i].fill(now)
	}
	return rows
}

// attentionWhere is the SQL form of Attention, for the "needs attention" filter.
const attentionWhere = `(o.id IS NULL OR o.membership = 'lapsed' OR (o.membership IN ('trialing','active') AND o.access_until < now() + interval '7 days'))`

func (h *Handler) businesses(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(web.QString(r, "q"))
	status := web.QString(r, "status")
	limit, err := web.QInt(r, "limit", 200, 1, 500)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if status != "" && !slices.Contains([]string{"trialing", "active", "lifetime", "lapsed", "attention"}, status) {
		httpx.Fail(w, r, httpx.BadRequest("invalid_query", "status must be trialing, active, lifetime, lapsed or attention"))
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[BusinessRow], error) {
		rows, err := database.Collect[BusinessRow](tx.Query(ctx, businessRowSelect+`
			WHERE ($1 = '' OR b.legal_name ILIKE '%' || $1 || '%' OR b.trading_name ILIKE '%' || $1 || '%' OR b.slug ILIKE '%' || $1 || '%'
			       OR o.email ILIKE '%' || $1 || '%' OR o.full_name ILIKE '%' || $1 || '%')
			  AND ($2 = '' OR ($2 = 'attention' AND `+attentionWhere+`) OR coalesce(o.membership, 'lapsed') = $2)
			ORDER BY b.created_at DESC LIMIT $3`, q, status, limit))
		return httpx.List[BusinessRow]{Data: fillAll(rows)}, err
	})
}

type Member struct {
	UserID      uuid.UUID  `json:"user_id" db:"user_id"`
	FullName    string     `json:"full_name" db:"full_name"`
	Email       string     `json:"email" db:"email"`
	Role        string     `json:"role" db:"role"`
	Status      string     `json:"status" db:"status"`
	MFAEnabled  bool       `json:"mfa_enabled" db:"mfa_enabled"`
	Membership  string     `json:"membership" db:"membership"`
	LastLoginAt *time.Time `json:"last_login_at" db:"last_login_at"`
	JoinedAt    time.Time  `json:"joined_at" db:"joined_at"`
}

type Invitation struct {
	ID        uuid.UUID `json:"id" db:"id"`
	Email     string    `json:"email" db:"email"`
	Role      string    `json:"role" db:"role"`
	ExpiresAt time.Time `json:"expires_at" db:"expires_at"`
	CreatedAt time.Time `json:"created_at" db:"created_at"`
}

type AuditRow struct {
	ID           int64           `json:"id" db:"id"`
	ActorLabel   string          `json:"actor" db:"actor_label"`
	Action       string          `json:"action" db:"action"`
	TargetType   string          `json:"target_type" db:"target_type"`
	TargetID     *string         `json:"target_id" db:"target_id"`
	BusinessID   *uuid.UUID      `json:"business_id" db:"business_id"`
	BusinessName *string         `json:"business_name" db:"business_name"`
	Detail       json.RawMessage `json:"detail" db:"detail"`
	IP           *string         `json:"ip" db:"ip"`
	CreatedAt    time.Time       `json:"created_at" db:"created_at"`
}

const auditSelect = `
	SELECT a.id, a.actor_label, a.action, a.target_type, a.target_id, a.business_id,
	       coalesce(b.trading_name, b.legal_name) AS business_name, a.detail, a.ip, a.created_at
	FROM platform_audit a LEFT JOIN businesses b ON b.id = a.business_id`

// BusinessDetail is one business with its people, invitations and console history.
type BusinessDetail struct {
	BusinessRow
	TradingName        *string      `json:"trading_name" db:"trading_name"`
	RegistrationNumber *string      `json:"registration_number" db:"registration_number"`
	VATNumber          *string      `json:"vat_number" db:"vat_number"`
	Industry           *string      `json:"industry" db:"industry"`
	Phone              *string      `json:"phone" db:"phone"`
	MembersList        []Member     `json:"member_list" db:"-"`
	Invitations        []Invitation `json:"invitations" db:"-"`
	History            []AuditRow   `json:"history" db:"-"`
}

func loadBusiness(ctx context.Context, tx pgx.Tx, id uuid.UUID) (*BusinessDetail, error) {
	d, err := database.One[BusinessDetail](tx.Query(ctx, strings.Replace(businessRowSelect, "b.created_at\n",
		"b.created_at, b.trading_name, b.registration_number, b.vat_number, b.industry, b.phone\n", 1)+` WHERE b.id = $1`, id))
	if database.NotFound(err) {
		return nil, httpx.NotFound("business")
	}
	if err != nil {
		return nil, err
	}
	d.fill(time.Now())
	if d.MembersList, err = database.Collect[Member](tx.Query(ctx, `
		SELECT m.user_id, u.full_name, u.email::text AS email, m.role, m.status, u.mfa_enabled,
		       `+billing.MembershipStatusSQL+` AS membership, u.last_login_at, m.created_at AS joined_at
		FROM business_members m JOIN users u ON u.id = m.user_id LEFT JOIN memberships ms ON ms.user_id = u.id
		WHERE m.business_id = $1 ORDER BY m.role = 'owner' DESC, u.full_name`, id)); err != nil {
		return nil, err
	}
	if d.Invitations, err = database.Collect[Invitation](tx.Query(ctx, `
		SELECT id, email::text AS email, role, expires_at, created_at FROM invitations
		WHERE business_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at DESC`, id)); err != nil {
		return nil, err
	}
	d.History, err = database.Collect[AuditRow](tx.Query(ctx, auditSelect+` WHERE a.business_id = $1 ORDER BY a.id DESC LIMIT 50`, id))
	return &d, err
}

func (h *Handler) business(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "businessID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*BusinessDetail, error) {
		return loadBusiness(ctx, tx, id)
	})
}

// recorder notes the status written, so email goes out only once the transaction committed.
type recorder struct {
	http.ResponseWriter
	status int
}

func (r *recorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

func (r *recorder) ok() bool { return r.status >= 200 && r.status < 300 }

// MemberInput gives someone access to a business: an existing account is added at once,
// anyone else gets an invitation by email.
type MemberInput struct {
	Email string `json:"email"`
	Role  string `json:"role"`
}

func (in *MemberInput) Validate() map[string]string {
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))
	v := validate.V{}
	v.Required("email", in.Email)
	v.Email("email", in.Email)
	v.OneOf("role", in.Role, authz.Roles...)
	return v.Result()
}

// MemberResult says whether the person was added or invited.
type MemberResult struct {
	Outcome  string          `json:"outcome"`
	Business *BusinessDetail `json:"business"`
}

func (h *Handler) addMember(out http.ResponseWriter, r *http.Request) {
	w := &recorder{ResponseWriter: out}
	id, err := web.ID(r, "businessID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var invite *[4]string
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in MemberInput) (*MemberResult, error) {
		d, err := loadBusiness(ctx, tx, id)
		if err != nil {
			return nil, err
		}
		var uid uuid.UUID
		err = tx.QueryRow(ctx, `SELECT id FROM users WHERE email = $1`, in.Email).Scan(&uid)
		if err != nil && !database.NotFound(err) {
			return nil, err
		}
		if err == nil {
			if _, err := tx.Exec(ctx, `INSERT INTO business_members (business_id, user_id, role, invited_by) VALUES ($1,$2,$3,$4)
				ON CONFLICT (business_id, user_id) DO UPDATE SET role = excluded.role, status = 'active'`, id, uid, in.Role, p.UserID); err != nil {
				return nil, err
			}
			if err := record(ctx, tx, p, "member.add", "member", uid.String(), &id, map[string]string{"email": in.Email, "role": in.Role}); err != nil {
				return nil, err
			}
			d, err := loadBusiness(ctx, tx, id)
			return &MemberResult{Outcome: "added", Business: d}, err
		}
		token, secret := business.InviteToken(id)
		var iid uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO invitations (business_id, email, role, token_hash, expires_at, created_by)
			VALUES ($1,$2,$3,$4, now() + interval '7 days', $5) RETURNING id`, id, in.Email, in.Role, crypto.Hash(secret), p.UserID).Scan(&iid); err != nil {
			return nil, err
		}
		if err := record(ctx, tx, p, "member.invite", "invitation", iid.String(), &id, map[string]string{"email": in.Email, "role": in.Role}); err != nil {
			return nil, err
		}
		invite = &[4]string{in.Email, d.Name, "Mind your Business support", token}
		d, err = loadBusiness(ctx, tx, id)
		return &MemberResult{Outcome: "invited", Business: d}, err
	})
	if invite != nil && w.ok() {
		if err := h.biz.SendInvite(context.WithoutCancel(r.Context()), invite[0], invite[1], invite[2], invite[3]); err != nil {
			slog.WarnContext(r.Context(), "invitation not sent", "err", err)
		}
	}
}

type MemberUpdate struct {
	Role   *string `json:"role"`
	Status *string `json:"status"`
}

func (in MemberUpdate) Validate() map[string]string {
	v := validate.V{}
	if in.Role != nil {
		v.OneOf("role", *in.Role, authz.Roles...)
	}
	if in.Status != nil {
		v.OneOf("status", *in.Status, "active", "suspended")
	}
	if in.Role == nil && in.Status == nil {
		v.Add("role", "change the role or the status")
	}
	return v.Result()
}

func (h *Handler) updateMember(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "businessID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	uid, err := web.ID(r, "userID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in MemberUpdate) (*BusinessDetail, error) {
		var role, status string
		if err := tx.QueryRow(ctx, `SELECT role, status FROM business_members WHERE business_id = $1 AND user_id = $2 FOR UPDATE`, id, uid).Scan(&role, &status); err != nil {
			if database.NotFound(err) {
				return nil, httpx.NotFound("member")
			}
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE business_members SET role = coalesce($3, role), status = coalesce($4, status) WHERE business_id = $1 AND user_id = $2`,
			id, uid, in.Role, in.Status); err != nil {
			return nil, err
		}
		var owners int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM business_members WHERE business_id = $1 AND role = 'owner' AND status = 'active'`, id).Scan(&owners); err != nil {
			return nil, err
		}
		if owners == 0 {
			return nil, httpx.Unprocessable("last_owner", "a business needs at least one active owner; make someone else owner first")
		}
		after := map[string]string{"role": role, "status": status}
		if in.Role != nil {
			after["role"] = *in.Role
		}
		if in.Status != nil {
			after["status"] = *in.Status
		}
		if err := record(ctx, tx, p, "member.update", "member", uid.String(), &id, map[string]any{
			"before": map[string]string{"role": role, "status": status}, "after": after}); err != nil {
			return nil, err
		}
		return loadBusiness(ctx, tx, id)
	})
}

// ---- overview --------------------------------------------------------------------------------

type Counts struct {
	Businesses       int `json:"businesses" db:"businesses"`
	ReadOnly         int `json:"read_only" db:"read_only"`
	NewBusinesses30d int `json:"new_businesses_30d" db:"new_businesses_30d"`
	Users            int `json:"users" db:"users"`
	NewUsers30d      int `json:"new_users_30d" db:"new_users_30d"`
	// Owners are the accounts that own a business: the people who pay. By membership.
	Owners   int `json:"owners" db:"owners"`
	Trialing int `json:"trialing" db:"trialing"`
	Monthly  int `json:"monthly" db:"monthly"`
	Lifetime int `json:"lifetime" db:"lifetime"`
	Lapsed   int `json:"lapsed" db:"lapsed"`
}

// PaymentRow is a membership payment with the member and invoice it belongs to.
type PaymentRow struct {
	ID            uuid.UUID `json:"id" db:"id"`
	InvoiceID     uuid.UUID `json:"invoice_id" db:"invoice_id"`
	InvoiceNumber string    `json:"invoice_number" db:"invoice_number"`
	Kind          string    `json:"kind" db:"kind"`
	UserID        uuid.UUID `json:"user_id" db:"user_id"`
	MemberName    string    `json:"member_name" db:"member_name"`
	AmountCents   int64     `json:"amount_cents" db:"amount_cents"`
	ReceivedOn    string    `json:"received_on" db:"received_on"`
	RecordedBy    *string   `json:"recorded_by" db:"recorded_by"`
}

// Overview is the console's home: the numbers, and the accounts that need someone to act.
type Overview struct {
	Counts                  Counts                 `json:"counts"`
	MonthlyRevenueCents     int64                  `json:"monthly_revenue_cents"`
	CollectedThisMonthCents int64                  `json:"collected_this_month_cents"`
	CollectedLastMonthCents int64                  `json:"collected_last_month_cents"`
	OpenInvoices            int                    `json:"open_invoices"`
	OpenInvoicesCents       int64                  `json:"open_invoices_cents"`
	AwaitingPayment         []billing.AdminInvoice `json:"awaiting_payment"`
	Attention               []BusinessRow          `json:"attention"`
	RecentBusinesses        []BusinessRow          `json:"recent_businesses"`
	RecentPayments          []PaymentRow           `json:"recent_payments"`
	BankConfigured          bool                   `json:"bank_configured"`
	MonthlyPriceCents       int64                  `json:"monthly_price_cents"`
	LifetimePriceCents      int64                  `json:"lifetime_price_cents"`
}

func (h *Handler) overview(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Overview, error) {
		o := &Overview{BankConfigured: h.cfg.Billing.BankReady(), MonthlyPriceCents: billing.MonthlyPriceCents, LifetimePriceCents: billing.LifetimePriceCents}
		c, err := database.One[Counts](tx.Query(ctx, `
			WITH owners AS (
			  SELECT `+billing.MembershipStatusSQL+` AS st FROM users u LEFT JOIN memberships ms ON ms.user_id = u.id
			  WHERE EXISTS (SELECT 1 FROM business_members m WHERE m.user_id = u.id AND m.role = 'owner' AND m.status = 'active'))
			SELECT (SELECT count(*) FROM businesses)::int AS businesses,
			       (SELECT count(*) FROM businesses b WHERE NOT EXISTS (SELECT 1 FROM business_members m
			          WHERE m.business_id = b.id AND m.role = 'owner' AND m.status = 'active' AND membership_active(m.user_id)))::int AS read_only,
			       (SELECT count(*) FROM businesses WHERE created_at > now() - interval '30 days')::int AS new_businesses_30d,
			       (SELECT count(*) FROM users)::int AS users,
			       (SELECT count(*) FROM users WHERE created_at > now() - interval '30 days')::int AS new_users_30d,
			       (SELECT count(*) FROM owners)::int AS owners,
			       (SELECT count(*) FROM owners WHERE st = 'trialing')::int AS trialing,
			       (SELECT count(*) FROM owners WHERE st = 'active')::int AS monthly,
			       (SELECT count(*) FROM owners WHERE st = 'lifetime')::int AS lifetime,
			       (SELECT count(*) FROM owners WHERE st = 'lapsed')::int AS lapsed`))
		if err != nil {
			return nil, err
		}
		o.Counts = c
		o.MonthlyRevenueCents = int64(c.Monthly) * billing.MonthlyPriceCents
		t := today()
		month := time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, time.UTC)
		if err := tx.QueryRow(ctx, `SELECT coalesce(sum(amount_cents) FILTER (WHERE received_on >= $1), 0),
			       coalesce(sum(amount_cents) FILTER (WHERE received_on >= $2 AND received_on < $1), 0)
			FROM membership_payments WHERE received_on >= $2`, month, month.AddDate(0, -1, 0)).Scan(&o.CollectedThisMonthCents, &o.CollectedLastMonthCents); err != nil {
			return nil, err
		}
		if err := tx.QueryRow(ctx, `SELECT count(*), coalesce(sum(total_cents), 0) FROM membership_invoices WHERE status = 'awaiting_payment'`).
			Scan(&o.OpenInvoices, &o.OpenInvoicesCents); err != nil {
			return nil, err
		}
		open, err := billing.AdminInvoices(ctx, tx, "awaiting_payment")
		if err != nil {
			return nil, err
		}
		o.AwaitingPayment = open[:min(len(open), 10)]
		if o.Attention, err = database.Collect[BusinessRow](tx.Query(ctx, businessRowSelect+` WHERE `+attentionWhere+`
			ORDER BY o.access_until NULLS FIRST LIMIT 50`)); err != nil {
			return nil, err
		}
		fillAll(o.Attention)
		if o.RecentBusinesses, err = database.Collect[BusinessRow](tx.Query(ctx, businessRowSelect+` ORDER BY b.created_at DESC LIMIT 8`)); err != nil {
			return nil, err
		}
		fillAll(o.RecentBusinesses)
		o.RecentPayments, err = database.Collect[PaymentRow](tx.Query(ctx, `
			SELECT p.id, p.invoice_id, i.number AS invoice_number, i.kind, p.user_id, u.full_name AS member_name,
			       p.amount_cents, p.received_on::text, r.full_name AS recorded_by
			FROM membership_payments p JOIN membership_invoices i ON i.id = p.invoice_id JOIN users u ON u.id = p.user_id
			LEFT JOIN users r ON r.id = p.recorded_by
			ORDER BY p.received_on DESC, p.created_at DESC LIMIT 8`))
		return o, err
	})
}

func (h *Handler) audit(w http.ResponseWriter, r *http.Request) {
	limit, err := web.QInt(r, "limit", 200, 1, 1000)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	biz, err := web.QUUID(r, "business_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[AuditRow], error) {
		rows, err := database.Collect[AuditRow](tx.Query(ctx, auditSelect+` WHERE ($1::uuid IS NULL OR a.business_id = $1) ORDER BY a.id DESC LIMIT $2`, biz, limit))
		return httpx.List[AuditRow]{Data: rows}, err
	})
}
