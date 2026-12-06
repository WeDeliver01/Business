package console

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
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
}

const userRowSelect = `
	SELECT u.id, u.email::text AS email, u.full_name, u.mfa_enabled, CASE WHEN u.locked_until > now() THEN u.locked_until END AS locked_until,
	       u.last_login_at, u.created_at, EXISTS (SELECT 1 FROM platform_admins a WHERE a.user_id = u.id) AS platform_admin,
	       (SELECT count(*) FROM business_members m WHERE m.user_id = u.id)::int AS businesses
	FROM users u`

func (h *Handler) users(w http.ResponseWriter, r *http.Request) {
	q := web.QString(r, "q")
	limit, err := web.QInt(r, "limit", 200, 1, 500)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[UserRow], error) {
		rows, err := database.Collect[UserRow](tx.Query(ctx, userRowSelect+`
			WHERE $1 = '' OR u.email::text ILIKE '%' || $1 || '%' OR u.full_name ILIKE '%' || $1 || '%'
			ORDER BY u.created_at DESC LIMIT $2`, q, limit))
		return httpx.List[UserRow]{Data: rows}, err
	})
}

type Membership struct {
	BusinessID  uuid.UUID  `json:"business_id" db:"business_id"`
	Name        string     `json:"name" db:"name"`
	Slug        string     `json:"slug" db:"slug"`
	Role        string     `json:"role" db:"role"`
	Status      string     `json:"status" db:"status"`
	Plan        string     `json:"plan" db:"plan"`
	PlanStatus  string     `json:"plan_status" db:"plan_status"`
	SuspendedAt *time.Time `json:"suspended_at" db:"suspended_at"`
}

type SecurityEvent struct {
	Kind      string    `json:"kind" db:"kind"`
	IP        *string   `json:"ip" db:"ip"`
	CreatedAt time.Time `json:"created_at" db:"created_at"`
}

// UserDetail is one account: its businesses, open sessions and recent security events.
type UserDetail struct {
	UserRow
	Memberships []Membership    `json:"memberships" db:"-"`
	Sessions    int             `json:"sessions" db:"-"`
	Events      []SecurityEvent `json:"events" db:"-"`
}

func loadUser(ctx context.Context, tx pgx.Tx, id uuid.UUID) (*UserDetail, error) {
	d, err := database.One[UserDetail](tx.Query(ctx, userRowSelect+` WHERE u.id = $1`, id))
	if database.NotFound(err) {
		return nil, httpx.NotFound("user")
	}
	if err != nil {
		return nil, err
	}
	if d.Memberships, err = database.Collect[Membership](tx.Query(ctx, `
		SELECT b.id AS business_id, coalesce(b.trading_name, b.legal_name) AS name, b.slug, m.role, m.status,
		       s.plan, s.status AS plan_status, b.suspended_at
		FROM business_members m JOIN businesses b ON b.id = m.business_id JOIN subscriptions s ON s.business_id = b.id
		WHERE m.user_id = $1 ORDER BY name`, id)); err != nil {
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

// ---- platform admins -------------------------------------------------------------------------

type Admin struct {
	UserID     uuid.UUID  `json:"user_id" db:"user_id"`
	Email      string     `json:"email" db:"email"`
	FullName   string     `json:"full_name" db:"full_name"`
	MFAEnabled bool       `json:"mfa_enabled" db:"mfa_enabled"`
	LastLogin  *time.Time `json:"last_login_at" db:"last_login_at"`
	GrantedBy  *string    `json:"granted_by" db:"granted_by"`
	CreatedAt  time.Time  `json:"created_at" db:"created_at"`
}

func listAdmins(ctx context.Context, q database.Querier) ([]Admin, error) {
	return database.Collect[Admin](q.Query(ctx, `
		SELECT a.user_id, u.email::text AS email, u.full_name, u.mfa_enabled, u.last_login_at, g.full_name AS granted_by, a.created_at
		FROM platform_admins a JOIN users u ON u.id = a.user_id LEFT JOIN users g ON g.id = a.granted_by ORDER BY a.created_at`))
}

func (h *Handler) admins(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Admin], error) {
		rows, err := listAdmins(ctx, tx)
		return httpx.List[Admin]{Data: rows}, err
	})
}

type AdminInput struct {
	Email string `json:"email"`
}

func (in *AdminInput) Validate() map[string]string {
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))
	v := validate.V{}
	v.Required("email", in.Email)
	v.Email("email", in.Email)
	return v.Result()
}

func (h *Handler) addAdmin(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in AdminInput) (httpx.List[Admin], error) {
		var uid uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT id FROM users WHERE email = $1`, in.Email).Scan(&uid); err != nil {
			if database.NotFound(err) {
				return httpx.List[Admin]{}, httpx.Invalid(map[string]string{"email": "no account uses this email; ask them to register first"})
			}
			return httpx.List[Admin]{}, err
		}
		tag, err := tx.Exec(ctx, `INSERT INTO platform_admins (user_id, granted_by) VALUES ($1,$2) ON CONFLICT DO NOTHING`, uid, p.UserID)
		if err != nil {
			return httpx.List[Admin]{}, err
		}
		if tag.RowsAffected() == 0 {
			return httpx.List[Admin]{}, httpx.Conflict("already_admin", "%s is already a platform admin", in.Email)
		}
		if err := securityEvent(ctx, tx, uid, "platform_admin.granted", p); err != nil {
			return httpx.List[Admin]{}, err
		}
		if err := record(ctx, tx, p, "admin.grant", "user", uid.String(), nil, map[string]string{"email": in.Email}); err != nil {
			return httpx.List[Admin]{}, err
		}
		rows, err := listAdmins(ctx, tx)
		return httpx.List[Admin]{Data: rows}, err
	})
}

func (h *Handler) removeAdmin(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "userID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, http.StatusNoContent, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		if id == p.UserID {
			return nil, httpx.Unprocessable("self", "another platform admin has to remove you")
		}
		var email string
		err := tx.QueryRow(ctx, `DELETE FROM platform_admins a USING users u WHERE a.user_id = $1 AND u.id = a.user_id RETURNING u.email::text`, id).Scan(&email)
		if database.NotFound(err) {
			return nil, httpx.NotFound("platform admin")
		}
		if err != nil {
			return nil, err
		}
		if err := securityEvent(ctx, tx, id, "platform_admin.revoked", p); err != nil {
			return nil, err
		}
		return nil, record(ctx, tx, p, "admin.revoke", "user", id.String(), nil, map[string]string{"email": email})
	})
}

// Grant and Revoke are the command-line way in, for the first admin and for recovery:
//
//	api platform-admin grant someone@example.com
func Grant(ctx context.Context, db *database.DB, email string) error {
	return cli(ctx, db, email, "admin.grant", `INSERT INTO platform_admins (user_id) VALUES ($1) ON CONFLICT DO NOTHING`)
}

func Revoke(ctx context.Context, db *database.DB, email string) error {
	return cli(ctx, db, email, "admin.revoke", `DELETE FROM platform_admins WHERE user_id = $1`)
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
