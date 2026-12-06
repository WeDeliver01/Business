// Package console is the platform console: where the people who run Mind your Business manage
// businesses, subscriptions, EFT payments, accounts and other platform admins.
//
// It sees account and billing data only. Its transactions carry the platform-admin flag, which
// opens a narrow set of policies (migration 00007) on businesses, members, invitations,
// subscriptions and platform payments. A business's books, customers, documents and every other
// table stay closed to it. Every action is written to platform_audit, and actions on a business
// are also written to that business's own audit log.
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
				httpx.Fail(w, r, httpx.E(http.StatusForbidden, "mfa_required", "turn on two-factor authentication to use the platform console"))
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
	r.Patch("/businesses/{businessID}/subscription", h.updateSubscription)
	r.Post("/businesses/{businessID}/payments", h.recordPayment)
	r.Post("/businesses/{businessID}/suspend", h.suspend)
	r.Post("/businesses/{businessID}/reactivate", h.reactivate)
	r.Post("/businesses/{businessID}/members", h.addMember)
	r.Patch("/businesses/{businessID}/members/{userID}", h.updateMember)
	r.Get("/payments", h.payments)
	r.Get("/users", h.users)
	r.Get("/users/{userID}", h.user)
	r.Post("/users/{userID}/sign-out", h.signOut)
	r.Post("/users/{userID}/unlock", h.unlock)
	r.Post("/users/{userID}/reset-mfa", h.resetMFA)
	r.Get("/admins", h.admins)
	r.Post("/admins", h.addAdmin)
	r.Delete("/admins/{userID}", h.removeAdmin)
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

// BusinessRow is a business as the console lists it: account and billing facts, no books.
type BusinessRow struct {
	ID               uuid.UUID  `json:"id" db:"id"`
	Slug             string     `json:"slug" db:"slug"`
	Name             string     `json:"name" db:"name"`
	LegalName        string     `json:"legal_name" db:"legal_name"`
	Email            *string    `json:"email" db:"email"`
	Plan             string     `json:"plan" db:"plan"`
	Status           string     `json:"status" db:"status"`
	TrialEndsAt      *time.Time `json:"trial_ends_at" db:"trial_ends_at"`
	CurrentPeriodEnd *time.Time `json:"current_period_end" db:"current_period_end"`
	PaymentReference string     `json:"payment_reference" db:"payment_reference"`
	SuspendedAt      *time.Time `json:"suspended_at" db:"suspended_at"`
	SuspendedReason  *string    `json:"suspended_reason" db:"suspended_reason"`
	OwnerName        *string    `json:"owner_name" db:"owner_name"`
	OwnerEmail       *string    `json:"owner_email" db:"owner_email"`
	Members          int        `json:"members" db:"members"`
	LastActiveAt     *time.Time `json:"last_active_at" db:"last_active_at"`
	CreatedAt        time.Time  `json:"created_at" db:"created_at"`
	MonthlyFeeCents  int64      `json:"monthly_fee_cents" db:"-"`
	// Attention is a short note when the account needs someone to act, empty otherwise.
	Attention string `json:"attention" db:"-"`
}

const businessRowSelect = `
	SELECT b.id, b.slug, coalesce(b.trading_name, b.legal_name) AS name, b.legal_name, b.email,
	       s.plan, s.status, s.trial_ends_at, s.current_period_end, b.payment_reference, b.suspended_at, b.suspended_reason,
	       o.full_name AS owner_name, o.email::text AS owner_email,
	       (SELECT count(*) FROM business_members m WHERE m.business_id = b.id AND m.status = 'active')::int AS members,
	       (SELECT max(u.last_login_at) FROM business_members m JOIN users u ON u.id = m.user_id WHERE m.business_id = b.id) AS last_active_at,
	       b.created_at
	FROM businesses b
	JOIN subscriptions s ON s.business_id = b.id
	LEFT JOIN LATERAL (
	  SELECT u.full_name, u.email FROM business_members m JOIN users u ON u.id = m.user_id
	  WHERE m.business_id = b.id AND m.role = 'owner' AND m.status = 'active' ORDER BY m.created_at LIMIT 1) o ON true`

func (b *BusinessRow) fill(now time.Time) {
	b.MonthlyFeeCents = business.Plans[b.Plan]
	switch {
	case b.SuspendedAt != nil:
		b.Attention = "Suspended"
	case b.Status == "past_due":
		b.Attention = "Payment overdue"
	case b.Status == "trialing" && b.TrialEndsAt != nil && b.TrialEndsAt.Before(now):
		b.Attention = "Trial ended"
	case b.Status == "trialing" && b.TrialEndsAt != nil && b.TrialEndsAt.Before(now.Add(7*24*time.Hour)):
		days := int(b.TrialEndsAt.Sub(now).Hours()/24) + 1
		b.Attention = fmt.Sprintf("Trial ends in %d day%s", days, plural(days))
	case b.Status == "active" && b.CurrentPeriodEnd != nil && b.CurrentPeriodEnd.Before(now):
		b.Attention = "Renewal overdue"
	case b.Status == "active" && b.CurrentPeriodEnd != nil && b.CurrentPeriodEnd.Before(now.Add(7*24*time.Hour)):
		b.Attention = "Renewal due"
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
const attentionWhere = `(b.suspended_at IS NOT NULL OR s.status = 'past_due'
	OR (s.status = 'trialing' AND s.trial_ends_at < now() + interval '7 days')
	OR (s.status = 'active' AND s.current_period_end < now() + interval '7 days'))`

func (h *Handler) businesses(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(web.QString(r, "q"))
	status := web.QString(r, "status")
	limit, err := web.QInt(r, "limit", 200, 1, 500)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if status != "" && !slices.Contains([]string{"trialing", "active", "past_due", "cancelled", "suspended", "attention"}, status) {
		httpx.Fail(w, r, httpx.BadRequest("invalid_query", "status must be trialing, active, past_due, cancelled, suspended or attention"))
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[BusinessRow], error) {
		rows, err := database.Collect[BusinessRow](tx.Query(ctx, businessRowSelect+`
			WHERE ($1 = '' OR b.legal_name ILIKE '%' || $1 || '%' OR b.trading_name ILIKE '%' || $1 || '%' OR b.slug ILIKE '%' || $1 || '%'
			       OR b.payment_reference ILIKE '%' || $1 || '%' OR o.email::text ILIKE '%' || $1 || '%')
			  AND ($2 = '' OR ($2 = 'suspended' AND b.suspended_at IS NOT NULL) OR ($2 = 'attention' AND `+attentionWhere+`)
			       OR ($2 NOT IN ('suspended','attention') AND s.status = $2 AND b.suspended_at IS NULL))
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

type Payment struct {
	ID               uuid.UUID `json:"id" db:"id"`
	BusinessID       uuid.UUID `json:"business_id" db:"business_id"`
	BusinessName     string    `json:"business_name" db:"business_name"`
	PaymentReference string    `json:"payment_reference" db:"payment_reference"`
	AmountCents      int64     `json:"amount_cents" db:"amount_cents"`
	PaidOn           string    `json:"paid_on" db:"paid_on"`
	Method           string    `json:"method" db:"method"`
	Reference        *string   `json:"reference" db:"reference"`
	Months           int       `json:"months" db:"months"`
	PeriodStart      string    `json:"period_start" db:"period_start"`
	PeriodEnd        string    `json:"period_end" db:"period_end"`
	Note             *string   `json:"note" db:"note"`
	RecordedBy       *string   `json:"recorded_by" db:"recorded_by"`
	CreatedAt        time.Time `json:"created_at" db:"created_at"`
}

const paymentSelect = `
	SELECT p.id, p.business_id, coalesce(b.trading_name, b.legal_name) AS business_name, b.payment_reference,
	       p.amount_cents, p.paid_on::text, p.method, p.reference, p.months, p.period_start::text, p.period_end::text,
	       p.note, u.full_name AS recorded_by, p.created_at
	FROM platform_payments p JOIN businesses b ON b.id = p.business_id LEFT JOIN users u ON u.id = p.recorded_by`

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

// BusinessDetail is one business with its people, invitations, payments and console history.
type BusinessDetail struct {
	BusinessRow
	TradingName        *string      `json:"trading_name" db:"trading_name"`
	RegistrationNumber *string      `json:"registration_number" db:"registration_number"`
	VATNumber          *string      `json:"vat_number" db:"vat_number"`
	Industry           *string      `json:"industry" db:"industry"`
	Phone              *string      `json:"phone" db:"phone"`
	MembersList        []Member     `json:"member_list" db:"-"`
	Invitations        []Invitation `json:"invitations" db:"-"`
	Payments           []Payment    `json:"payments" db:"-"`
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
		SELECT m.user_id, u.full_name, u.email::text AS email, m.role, m.status, u.mfa_enabled, u.last_login_at, m.created_at AS joined_at
		FROM business_members m JOIN users u ON u.id = m.user_id WHERE m.business_id = $1
		ORDER BY m.role = 'owner' DESC, u.full_name`, id)); err != nil {
		return nil, err
	}
	if d.Invitations, err = database.Collect[Invitation](tx.Query(ctx, `
		SELECT id, email::text AS email, role, expires_at, created_at FROM invitations
		WHERE business_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now() ORDER BY created_at DESC`, id)); err != nil {
		return nil, err
	}
	if d.Payments, err = database.Collect[Payment](tx.Query(ctx, paymentSelect+` WHERE p.business_id = $1 ORDER BY p.paid_on DESC, p.created_at DESC`, id)); err != nil {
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

// SubscriptionUpdate changes a business's plan, status or dates by hand. Dates are YYYY-MM-DD.
type SubscriptionUpdate struct {
	Plan             *string `json:"plan"`
	Status           *string `json:"status"`
	TrialEndsAt      *string `json:"trial_ends_at"`
	CurrentPeriodEnd *string `json:"current_period_end"`
}

func (in SubscriptionUpdate) Validate() map[string]string {
	v := validate.V{}
	if in.Plan != nil {
		v.OneOf("plan", *in.Plan, business.PlanOrder...)
	}
	if in.Status != nil {
		v.OneOf("status", *in.Status, "trialing", "active", "past_due", "cancelled")
	}
	if in.TrialEndsAt != nil {
		v.Date("trial_ends_at", *in.TrialEndsAt)
	}
	if in.CurrentPeriodEnd != nil {
		v.Date("current_period_end", *in.CurrentPeriodEnd)
	}
	if in.Plan == nil && in.Status == nil && in.TrialEndsAt == nil && in.CurrentPeriodEnd == nil {
		v.Add("plan", "change at least one of plan, status, trial_ends_at or current_period_end")
	}
	return v.Result()
}

type subState struct {
	Plan             string     `json:"plan" db:"plan"`
	Status           string     `json:"status" db:"status"`
	TrialEndsAt      *time.Time `json:"trial_ends_at" db:"trial_ends_at"`
	CurrentPeriodEnd *time.Time `json:"current_period_end" db:"current_period_end"`
}

func lockSubscription(ctx context.Context, tx pgx.Tx, id uuid.UUID) (subState, error) {
	s, err := database.One[subState](tx.Query(ctx, `SELECT plan, status, trial_ends_at, current_period_end FROM subscriptions WHERE business_id = $1 FOR UPDATE`, id))
	if database.NotFound(err) {
		return s, httpx.NotFound("business")
	}
	return s, err
}

// endOfDay is the end of a local date: a plan paid up to 31 March runs through that day.
func endOfDay(d time.Time) time.Time {
	return time.Date(d.Year(), d.Month(), d.Day(), 23, 59, 59, 0, sast)
}

func (h *Handler) updateSubscription(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "businessID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in SubscriptionUpdate) (*BusinessDetail, error) {
		before, err := lockSubscription(ctx, tx, id)
		if err != nil {
			return nil, err
		}
		var trial, period *time.Time
		if in.TrialEndsAt != nil {
			t, _ := time.Parse(time.DateOnly, *in.TrialEndsAt)
			t = endOfDay(t)
			trial = &t
		}
		if in.CurrentPeriodEnd != nil {
			t, _ := time.Parse(time.DateOnly, *in.CurrentPeriodEnd)
			t = endOfDay(t)
			period = &t
		}
		after, err := database.One[subState](tx.Query(ctx, `
			UPDATE subscriptions SET plan = coalesce($2, plan), status = coalesce($3, status),
			       trial_ends_at = coalesce($4, trial_ends_at), current_period_end = coalesce($5, current_period_end)
			WHERE business_id = $1 RETURNING plan, status, trial_ends_at, current_period_end`, id, in.Plan, in.Status, trial, period))
		if err != nil {
			return nil, err
		}
		if err := record(ctx, tx, p, "subscription.update", "subscription", id.String(), &id, map[string]any{"before": before, "after": after}); err != nil {
			return nil, err
		}
		return loadBusiness(ctx, tx, id)
	})
}

// PaymentInput records a subscription payment, normally an EFT seen on the bank statement.
// It extends the paid period by Months from where the current one ends.
type PaymentInput struct {
	AmountCents int64   `json:"amount_cents"`
	PaidOn      string  `json:"paid_on"`
	Months      int     `json:"months"`
	Method      string  `json:"method"`
	Reference   *string `json:"reference"`
	Note        *string `json:"note"`
}

func (in *PaymentInput) Validate() map[string]string {
	v := validate.V{}
	v.Positive("amount_cents", in.AmountCents)
	if in.PaidOn == "" {
		in.PaidOn = today().Format(time.DateOnly)
	}
	v.Date("paid_on", in.PaidOn)
	if d, err := time.Parse(time.DateOnly, in.PaidOn); err == nil && d.After(today()) {
		v.Add("paid_on", "cannot be in the future")
	}
	if in.Months == 0 {
		in.Months = 1
	}
	if in.Months < 1 || in.Months > 24 {
		v.Add("months", "must be 1 to 24")
	}
	if in.Method == "" {
		in.Method = "eft"
	}
	v.OneOf("method", in.Method, "eft", "card", "cash", "other")
	if in.Reference != nil {
		v.MaxLen("reference", *in.Reference, 120)
	}
	if in.Note != nil {
		v.MaxLen("note", *in.Note, 500)
	}
	return v.Result()
}

// PaymentResult is the recorded payment and the business as it now stands.
type PaymentResult struct {
	Payment  Payment         `json:"payment"`
	Business *BusinessDetail `json:"business"`
}

// periodStart is where a payment's months begin: the end of the paid period for a business that
// is paying (so arrears are covered first), the end of a running trial, otherwise today.
func periodStart(s subState, now time.Time) time.Time {
	day := func(t time.Time) time.Time {
		l := t.In(sast)
		return time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, time.UTC)
	}
	switch {
	case (s.Status == "active" || s.Status == "past_due") && s.CurrentPeriodEnd != nil:
		return day(*s.CurrentPeriodEnd).AddDate(0, 0, 1)
	case s.Status == "trialing" && s.TrialEndsAt != nil && s.TrialEndsAt.After(now):
		return day(*s.TrialEndsAt).AddDate(0, 0, 1)
	}
	return today()
}

func (h *Handler) recordPayment(out http.ResponseWriter, r *http.Request) {
	w := &recorder{ResponseWriter: out}
	id, err := web.ID(r, "businessID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var receipt *mailer.Message
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in PaymentInput) (*PaymentResult, error) {
		sub, err := lockSubscription(ctx, tx, id)
		if err != nil {
			return nil, err
		}
		start := periodStart(sub, time.Now())
		end := start.AddDate(0, in.Months, -1)
		status := "active"
		if end.Before(today()) {
			status = "past_due" // still in arrears after this payment
		}
		var pid uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO platform_payments (business_id, amount_cents, paid_on, method, reference, months, period_start, period_end, note, recorded_by)
			VALUES ($1,$2,$3,$4,nullif(trim($5),''),$6,$7,$8,nullif(trim($9),''),$10) RETURNING id`,
			id, in.AmountCents, in.PaidOn, in.Method, in.Reference, in.Months, start, end, in.Note, p.UserID).Scan(&pid); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE subscriptions SET status = $2, current_period_end = $3 WHERE business_id = $1`, id, status, endOfDay(end)); err != nil {
			return nil, err
		}
		if err := record(ctx, tx, p, "payment.record", "payment", pid.String(), &id, map[string]any{
			"amount_cents": in.AmountCents, "paid_on": in.PaidOn, "months": in.Months, "method": in.Method, "reference": in.Reference,
			"paid_up_to": end.Format(time.DateOnly), "status": status}); err != nil {
			return nil, err
		}
		pay, err := database.One[Payment](tx.Query(ctx, paymentSelect+` WHERE p.id = $1`, pid))
		if err != nil {
			return nil, err
		}
		d, err := loadBusiness(ctx, tx, id)
		if err != nil {
			return nil, err
		}
		if d.OwnerEmail != nil {
			receipt = &mailer.Message{To: *d.OwnerEmail, Subject: "Payment received for " + d.Name,
				Text: fmt.Sprintf("Thank you. We received %s for %s (reference %s), paid on %s.\n\nYour %s plan is paid up to %s.\n\nYou can see your payments in Settings, Plan and billing:\n%s/b/%s/settings",
					rands(in.AmountCents), d.Name, d.PaymentReference, in.PaidOn, planName(d.Plan), end.Format("2 January 2006"), h.cfg.PublicURL, d.Slug)}
		}
		return &PaymentResult{Payment: pay, Business: d}, nil
	})
	// The receipt goes after the commit; a mail failure does not undo the payment.
	if receipt != nil && w.ok() {
		if err := h.mail.Send(context.WithoutCancel(r.Context()), *receipt); err != nil {
			slog.WarnContext(r.Context(), "payment receipt not sent", "err", err)
		}
	}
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

// rands formats cents as South African rand for an email: R1 499.00.
func rands(cents int64) string {
	s := fmt.Sprintf("%d", cents/100)
	var b strings.Builder
	for i, c := range s {
		if i > 0 && (len(s)-i)%3 == 0 {
			b.WriteByte(' ')
		}
		b.WriteRune(c)
	}
	return fmt.Sprintf("R%s.%02d", b.String(), cents%100)
}

func planName(plan string) string {
	return map[string]string{"essential": "Essential", "growth": "Growth", "professional": "Professional", "business_plus": "Business Plus"}[plan]
}

type SuspendInput struct {
	Reason string `json:"reason"`
}

func (in *SuspendInput) Validate() map[string]string {
	in.Reason = strings.TrimSpace(in.Reason)
	v := validate.V{}
	v.Required("reason", in.Reason)
	v.MaxLen("reason", in.Reason, 300)
	return v.Result()
}

func (h *Handler) suspend(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "businessID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in SuspendInput) (*BusinessDetail, error) {
		tag, err := tx.Exec(ctx, `UPDATE businesses SET suspended_at = now(), suspended_reason = $2 WHERE id = $1 AND suspended_at IS NULL`, id, in.Reason)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			if _, err := loadBusiness(ctx, tx, id); err != nil {
				return nil, err
			}
			return nil, httpx.Conflict("already_suspended", "this business is already suspended")
		}
		if err := record(ctx, tx, p, "business.suspend", "business", id.String(), &id, map[string]string{"reason": in.Reason}); err != nil {
			return nil, err
		}
		return loadBusiness(ctx, tx, id)
	})
}

func (h *Handler) reactivate(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "businessID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*BusinessDetail, error) {
		tag, err := tx.Exec(ctx, `UPDATE businesses SET suspended_at = NULL, suspended_reason = NULL WHERE id = $1 AND suspended_at IS NOT NULL`, id)
		if err != nil {
			return nil, err
		}
		if tag.RowsAffected() == 0 {
			if _, err := loadBusiness(ctx, tx, id); err != nil {
				return nil, err
			}
			return nil, httpx.Conflict("not_suspended", "this business is not suspended")
		}
		if err := record(ctx, tx, p, "business.reactivate", "business", id.String(), &id, nil); err != nil {
			return nil, err
		}
		return loadBusiness(ctx, tx, id)
	})
}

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

// ---- overview and payments -------------------------------------------------------------------

type PlanCount struct {
	Plan            string `json:"plan" db:"plan"`
	Active          int    `json:"active" db:"active"`
	Trialing        int    `json:"trialing" db:"trialing"`
	MonthlyFeeCents int64  `json:"monthly_fee_cents" db:"-"`
}

type Counts struct {
	Businesses       int `json:"businesses" db:"businesses"`
	Active           int `json:"active" db:"active"`
	Trialing         int `json:"trialing" db:"trialing"`
	PastDue          int `json:"past_due" db:"past_due"`
	Cancelled        int `json:"cancelled" db:"cancelled"`
	Suspended        int `json:"suspended" db:"suspended"`
	NewBusinesses30d int `json:"new_businesses_30d" db:"new_businesses_30d"`
	Users            int `json:"users" db:"users"`
	NewUsers30d      int `json:"new_users_30d" db:"new_users_30d"`
}

// Overview is the console's home: the numbers, and the accounts that need someone to act.
type Overview struct {
	Counts                  Counts        `json:"counts"`
	MRRCents                int64         `json:"mrr_cents"`
	CollectedThisMonthCents int64         `json:"collected_this_month_cents"`
	CollectedLastMonthCents int64         `json:"collected_last_month_cents"`
	Plans                   []PlanCount   `json:"plans"`
	Attention               []BusinessRow `json:"attention"`
	RecentBusinesses        []BusinessRow `json:"recent_businesses"`
	RecentPayments          []Payment     `json:"recent_payments"`
	EFTConfigured           bool          `json:"eft_configured"`
}

func (h *Handler) overview(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Overview, error) {
		o := &Overview{EFTConfigured: h.cfg.EFT.Configured()}
		c, err := database.One[Counts](tx.Query(ctx, `
			SELECT count(*)::int AS businesses,
			       count(*) FILTER (WHERE s.status = 'active' AND b.suspended_at IS NULL)::int AS active,
			       count(*) FILTER (WHERE s.status = 'trialing' AND b.suspended_at IS NULL)::int AS trialing,
			       count(*) FILTER (WHERE s.status = 'past_due' AND b.suspended_at IS NULL)::int AS past_due,
			       count(*) FILTER (WHERE s.status = 'cancelled' AND b.suspended_at IS NULL)::int AS cancelled,
			       count(*) FILTER (WHERE b.suspended_at IS NOT NULL)::int AS suspended,
			       count(*) FILTER (WHERE b.created_at > now() - interval '30 days')::int AS new_businesses_30d,
			       (SELECT count(*) FROM users)::int AS users,
			       (SELECT count(*) FROM users WHERE created_at > now() - interval '30 days')::int AS new_users_30d
			FROM businesses b JOIN subscriptions s ON s.business_id = b.id`))
		if err != nil {
			return nil, err
		}
		o.Counts = c
		plans, err := database.Collect[PlanCount](tx.Query(ctx, `
			SELECT s.plan, count(*) FILTER (WHERE s.status = 'active')::int AS active, count(*) FILTER (WHERE s.status = 'trialing')::int AS trialing
			FROM subscriptions s JOIN businesses b ON b.id = s.business_id WHERE b.suspended_at IS NULL GROUP BY s.plan`))
		if err != nil {
			return nil, err
		}
		for _, name := range business.PlanOrder {
			pc := PlanCount{Plan: name, MonthlyFeeCents: business.Plans[name]}
			for _, x := range plans {
				if x.Plan == name {
					pc.Active, pc.Trialing = x.Active, x.Trialing
				}
			}
			o.MRRCents += int64(pc.Active) * pc.MonthlyFeeCents
			o.Plans = append(o.Plans, pc)
		}
		t := today()
		month := time.Date(t.Year(), t.Month(), 1, 0, 0, 0, 0, time.UTC)
		if err := tx.QueryRow(ctx, `SELECT coalesce(sum(amount_cents) FILTER (WHERE paid_on >= $1), 0), coalesce(sum(amount_cents) FILTER (WHERE paid_on >= $2 AND paid_on < $1), 0)
			FROM platform_payments WHERE paid_on >= $2`, month, month.AddDate(0, -1, 0)).Scan(&o.CollectedThisMonthCents, &o.CollectedLastMonthCents); err != nil {
			return nil, err
		}
		if o.Attention, err = database.Collect[BusinessRow](tx.Query(ctx, businessRowSelect+` WHERE `+attentionWhere+`
			ORDER BY b.suspended_at IS NOT NULL, least(s.trial_ends_at, s.current_period_end) NULLS LAST LIMIT 50`)); err != nil {
			return nil, err
		}
		fillAll(o.Attention)
		if o.RecentBusinesses, err = database.Collect[BusinessRow](tx.Query(ctx, businessRowSelect+` ORDER BY b.created_at DESC LIMIT 8`)); err != nil {
			return nil, err
		}
		fillAll(o.RecentBusinesses)
		o.RecentPayments, err = database.Collect[Payment](tx.Query(ctx, paymentSelect+` ORDER BY p.paid_on DESC, p.created_at DESC LIMIT 8`))
		return o, err
	})
}

func (h *Handler) payments(w http.ResponseWriter, r *http.Request) {
	limit, err := web.QInt(r, "limit", 200, 1, 1000)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Payment], error) {
		rows, err := database.Collect[Payment](tx.Query(ctx, paymentSelect+` ORDER BY p.paid_on DESC, p.created_at DESC LIMIT $1`, limit))
		return httpx.List[Payment]{Data: rows}, err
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
