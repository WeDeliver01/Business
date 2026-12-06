package console

import (
	"context"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/billing"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

// ---- people ----------------------------------------------------------------------------------

type UserRow struct {
	ID            uuid.UUID  `json:"id" db:"id"`
	Email         string     `json:"email" db:"email"`
	FullName      string     `json:"full_name" db:"full_name"`
	MFAEnabled    bool       `json:"mfa_enabled" db:"mfa_enabled"`
	LockedUntil   *time.Time `json:"locked_until" db:"locked_until"`
	LastLoginAt   *time.Time `json:"last_login_at" db:"last_login_at"`
	CreatedAt     time.Time  `json:"created_at" db:"created_at"`
	PlatformAdmin bool       `json:"platform_admin" db:"platform_admin"`
	Businesses    int        `json:"businesses" db:"businesses"`
	// Businesses this person owns, whose access follows their membership.
	Owns          int        `json:"owns" db:"owns"`
	Membership    string     `json:"membership" db:"membership"` // trialing | active | lifetime | lapsed
	TrialEndsAt   *time.Time `json:"trial_ends_at" db:"trial_ends_at"`
	PaidThrough   *time.Time `json:"paid_through" db:"paid_through"`
	LifetimeSince *time.Time `json:"lifetime_since" db:"lifetime_since"`
	AccessUntil   *time.Time `json:"access_until" db:"access_until"`
	// The number of the invoice awaiting payment, if there is one.
	OpenInvoice *string `json:"open_invoice" db:"open_invoice"`
}

var userRowSelect = `
	SELECT u.id, u.email::text AS email, u.full_name, u.mfa_enabled, CASE WHEN u.locked_until > now() THEN u.locked_until END AS locked_until,
	       u.last_login_at, u.created_at, u.platform_admin,
	       (SELECT count(*) FROM business_members m WHERE m.user_id = u.id)::int AS businesses,
	       (SELECT count(*) FROM business_members m WHERE m.user_id = u.id AND m.role = 'owner' AND m.status = 'active')::int AS owns,
	       ` + billing.MembershipStatusSQL + ` AS membership, ms.trial_ends_at, ms.paid_through, ms.lifetime_since,
	       ` + billing.AccessUntilSQL + ` AS access_until,
	       (SELECT i.number FROM membership_invoices i WHERE i.user_id = u.id AND i.status = 'awaiting_payment') AS open_invoice
	FROM users u LEFT JOIN memberships ms ON ms.user_id = u.id`

func (h *Handler) users(w http.ResponseWriter, r *http.Request) {
	q := web.QString(r, "q")
	status := web.QString(r, "status")
	limit, err := web.QInt(r, "limit", 200, 1, 500)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if status != "" && !slices.Contains([]string{"owners", "trialing", "active", "lifetime", "lapsed"}, status) {
		httpx.Fail(w, r, httpx.BadRequest("invalid_query", "status must be owners, trialing, active, lifetime or lapsed"))
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[UserRow], error) {
		rows, err := database.Collect[UserRow](tx.Query(ctx, `SELECT * FROM (`+userRowSelect+`) x
			WHERE ($1 = '' OR x.email ILIKE '%' || $1 || '%' OR x.full_name ILIKE '%' || $1 || '%' OR x.open_invoice ILIKE '%' || $1 || '%')
			  AND ($2 = '' OR ($2 = 'owners' AND x.owns > 0) OR x.membership = $2)
			ORDER BY x.created_at DESC LIMIT $3`, q, status, limit))
		return httpx.List[UserRow]{Data: rows}, err
	})
}

type UserBusiness struct {
	BusinessID uuid.UUID `json:"business_id" db:"business_id"`
	Name       string    `json:"name" db:"name"`
	Slug       string    `json:"slug" db:"slug"`
	Role       string    `json:"role" db:"role"`
	Status     string    `json:"status" db:"status"`
}

type SecurityEvent struct {
	Kind      string    `json:"kind" db:"kind"`
	IP        *string   `json:"ip" db:"ip"`
	CreatedAt time.Time `json:"created_at" db:"created_at"`
}

// UserDetail is one account: its membership with invoices and payments, its businesses, open
// sessions and recent security events.
type UserDetail struct {
	UserRow
	BusinessList []UserBusiness    `json:"business_list" db:"-"`
	Invoices     []billing.Invoice `json:"invoices" db:"-"`
	Payments     []billing.Payment `json:"payments" db:"-"`
	Sessions     int               `json:"sessions" db:"-"`
	Events       []SecurityEvent   `json:"events" db:"-"`
}

func loadUser(ctx context.Context, tx pgx.Tx, id uuid.UUID) (*UserDetail, error) {
	d, err := database.One[UserDetail](tx.Query(ctx, userRowSelect+` WHERE u.id = $1`, id))
	if database.NotFound(err) {
		return nil, httpx.NotFound("user")
	}
	if err != nil {
		return nil, err
	}
	if d.BusinessList, err = database.Collect[UserBusiness](tx.Query(ctx, `
		SELECT b.id AS business_id, coalesce(b.trading_name, b.legal_name) AS name, b.slug, m.role, m.status
		FROM business_members m JOIN businesses b ON b.id = m.business_id
		WHERE m.user_id = $1 ORDER BY name`, id)); err != nil {
		return nil, err
	}
	if d.Invoices, err = billing.Invoices(ctx, tx, id); err != nil {
		return nil, err
	}
	if d.Payments, err = billing.Payments(ctx, tx, id); err != nil {
		return nil, err
	}
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM sessions WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now()`, id).Scan(&d.Sessions); err != nil {
		return nil, err
	}
	d.Events, err = database.Collect[SecurityEvent](tx.Query(ctx, `
		SELECT kind, ip, created_at FROM security_events WHERE user_id = $1 ORDER BY created_at DESC LIMIT 25`, id))
	return &d, err
}

func (h *Handler) user(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "userID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*UserDetail, error) {
		return loadUser(ctx, tx, id)
	})
}

func securityEvent(ctx context.Context, tx pgx.Tx, uid uuid.UUID, kind string, by *authz.Principal) error {
	_, err := tx.Exec(ctx, `INSERT INTO security_events (user_id, kind, ip, detail) VALUES ($1,$2,$3, jsonb_build_object('by', $4::text))`,
		uid, kind, httpx.ClientIP(ctx), by.Email)
	return err
}

// userAction runs one support action on an account that is not the caller's own.
func userAction(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID, action string, stmts ...string) (*UserDetail, error) {
	if id == p.UserID {
		return nil, httpx.Unprocessable("self", "use your own security settings for your account")
	}
	if _, err := loadUser(ctx, tx, id); err != nil {
		return nil, err
	}
	for _, stmt := range stmts {
		if _, err := tx.Exec(ctx, stmt, id); err != nil {
			return nil, err
		}
	}
	if err := securityEvent(ctx, tx, id, "support."+action, p); err != nil {
		return nil, err
	}
	if err := record(ctx, tx, p, "user."+action, "user", id.String(), nil, nil); err != nil {
		return nil, err
	}
	return loadUser(ctx, tx, id)
}

// signOut ends every session of the account, for a lost phone or a shared password.
func (h *Handler) signOut(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "userID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*UserDetail, error) {
		return userAction(ctx, tx, p, id, "sign_out",
			`UPDATE sessions SET revoked_at = now(), revoked_reason = 'revoked_by_platform' WHERE user_id = $1 AND revoked_at IS NULL`)
	})
}

// unlock clears a lock from too many wrong passwords.
func (h *Handler) unlock(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "userID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*UserDetail, error) {
		return userAction(ctx, tx, p, id, "unlock", `UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1`)
	})
}

// resetMFA turns two-factor off for someone who lost their authenticator, and signs them out.
// Confirm who is asking before using it: it removes the account's second factor.
func (h *Handler) resetMFA(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "userID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*UserDetail, error) {
		return userAction(ctx, tx, p, id, "reset_mfa",
			`UPDATE users SET mfa_enabled = false, mfa_secret_enc = NULL WHERE id = $1`,
			`UPDATE sessions SET revoked_at = now(), revoked_reason = 'mfa_reset_by_platform' WHERE user_id = $1 AND revoked_at IS NULL`)
	})
}

// TrialInput moves the end of a person's trial, a local date (YYYY-MM-DD). The trial runs to the
// end of that day. Use it to give someone more time; payments still extend from the later end.
type TrialInput struct {
	TrialEndsAt string `json:"trial_ends_at"`
}

func (in *TrialInput) Validate() map[string]string {
	v := validate.V{}
	v.Date("trial_ends_at", in.TrialEndsAt)
	if d, err := time.Parse(time.DateOnly, in.TrialEndsAt); err == nil {
		if !d.After(today()) {
			v.Add("trial_ends_at", "must be after today")
		} else if d.After(today().AddDate(1, 0, 0)) {
			v.Add("trial_ends_at", "can be at most a year from today")
		}
	}
	return v.Result()
}

func (h *Handler) extendTrial(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "userID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in TrialInput) (*UserDetail, error) {
		if id == p.UserID {
			return nil, httpx.Unprocessable("self", "another platform admin has to change your own trial")
		}
		u, err := loadUser(ctx, tx, id)
		if err != nil {
			return nil, err
		}
		if u.LifetimeSince != nil {
			return nil, httpx.Conflict("lifetime_member", "this member already has lifetime access")
		}
		d, _ := time.Parse(time.DateOnly, in.TrialEndsAt)
		end := time.Date(d.Year(), d.Month(), d.Day(), 23, 59, 59, 0, sast)
		if _, err := tx.Exec(ctx, `INSERT INTO memberships (user_id, trial_ends_at) VALUES ($1,$2)
			ON CONFLICT (user_id) DO UPDATE SET trial_ends_at = excluded.trial_ends_at`, id, end); err != nil {
			return nil, err
		}
		if err := record(ctx, tx, p, "membership.trial", "user", id.String(), nil, map[string]any{
			"email": u.Email, "before": u.TrialEndsAt, "after": end}); err != nil {
			return nil, err
		}
		return loadUser(ctx, tx, id)
	})
}

// ---- platform admins -------------------------------------------------------------------------

type Admin struct {
	UserID     uuid.UUID  `json:"user_id" db:"user_id"`
	Email      string     `json:"email" db:"email"`
	FullName   string     `json:"full_name" db:"full_name"`
	MFAEnabled bool       `json:"mfa_enabled" db:"mfa_enabled"`
	LastLogin  *time.Time `json:"last_login_at" db:"last_login_at"`
}

func listAdmins(ctx context.Context, q database.Querier) ([]Admin, error) {
	return database.Collect[Admin](q.Query(ctx, `
		SELECT id AS user_id, email::text AS email, full_name, mfa_enabled, last_login_at
		FROM users WHERE platform_admin ORDER BY full_name`))
}

// admins lists platform admins. Granting and revoking is done on the server's command line only.
func (h *Handler) admins(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Admin], error) {
		rows, err := listAdmins(ctx, tx)
		return httpx.List[Admin]{Data: rows}, err
	})
}

// Grant and Revoke are the only way to change who is a platform admin, from the server:
//
//	api grant-admin someone@example.com
func Grant(ctx context.Context, db *database.DB, email string) error {
	return cli(ctx, db, email, "admin.grant", `UPDATE users SET platform_admin = true WHERE id = $1`)
}

func Revoke(ctx context.Context, db *database.DB, email string) error {
	return cli(ctx, db, email, "admin.revoke", `UPDATE users SET platform_admin = false WHERE id = $1`)
}

func cli(ctx context.Context, db *database.DB, email, action, stmt string) error {
	email = strings.ToLower(strings.TrimSpace(email))
	return db.Tx(ctx, database.Scope{}, func(tx pgx.Tx) error {
		var uid uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT id FROM users WHERE email = $1`, email).Scan(&uid); err != nil {
			if database.NotFound(err) {
				return fmt.Errorf("no account uses %s; register it in the web app first", email)
			}
			return err
		}
		if _, err := tx.Exec(ctx, stmt, uid); err != nil {
			return err
		}
		kind := map[string]string{"admin.grant": "platform_admin.granted", "admin.revoke": "platform_admin.revoked"}[action]
		if _, err := tx.Exec(ctx, `INSERT INTO security_events (user_id, kind, detail) VALUES ($1,$2,'{"by":"command line"}')`, uid, kind); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `INSERT INTO platform_audit (actor_label, action, target_type, target_id, detail)
			VALUES ('command line', $1, 'user', $2, jsonb_build_object('email', $3::text))`, action, uid.String(), email)
		return err
	})
}

// Admins lists platform admins for the command line.
func Admins(ctx context.Context, db *database.DB) ([]Admin, error) {
	return listAdmins(ctx, db.Pool)
}
