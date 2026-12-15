// Package identity owns users, sessions, MFA and password recovery. It is global (not tenant
// scoped); tenancy decides what a signed-in user may do inside a business.
package identity

import (
	"context"
	"encoding/json"
	"errors"
	"github.com/wedeliver01/business-os/services/api/internal/billing"
	"github.com/wedeliver01/business-os/services/api/internal/privacy"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/pquerna/otp"
	"github.com/pquerna/otp/totp"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/crypto"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/mailer"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
)

const (
	AccessCookie  = "bos_at"
	RefreshCookie = "bos_rt"
	CSRFHeader    = "X-Requested-With"
	maxFailures   = 5
	lockFor       = 15 * time.Minute
)

type Service struct {
	db     *database.DB
	cfg    config.Config
	sealer *crypto.Sealer
	mail   mailer.Mailer
}

func NewService(db *database.DB, cfg config.Config, mail mailer.Mailer) (*Service, error) {
	s, err := crypto.NewSealer(cfg.EncryptionKey)
	if err != nil {
		return nil, err
	}
	return &Service{db: db, cfg: cfg, sealer: s, mail: mail}, nil
}

type User struct {
	ID         uuid.UUID `json:"id" db:"id"`
	Email      string    `json:"email" db:"email"`
	FullName   string    `json:"full_name" db:"full_name"`
	MFAEnabled bool      `json:"mfa_enabled" db:"mfa_enabled"`
	// PlatformAdmin marks people who run the service; the web app shows them the console.
	PlatformAdmin bool       `json:"platform_admin" db:"platform_admin"`
	LastLoginAt   *time.Time `json:"last_login_at" db:"last_login_at"`
	CreatedAt     time.Time  `json:"created_at" db:"created_at"`
}

type Tokens struct {
	AccessToken      string    `json:"access_token"`
	AccessExpiresAt  time.Time `json:"access_expires_at"`
	RefreshToken     string    `json:"refresh_token"`
	RefreshExpiresAt time.Time `json:"refresh_expires_at"`
}

type AuthResult struct {
	User        *User   `json:"user,omitempty"`
	MFARequired bool    `json:"mfa_required"`
	MFAToken    string  `json:"mfa_token,omitempty"`
	Tokens      *Tokens `json:"tokens,omitempty"`
	tokens      *Tokens
}

func (s *Service) event(ctx context.Context, q database.Querier, userID *uuid.UUID, kind string, detail map[string]any) {
	b, _ := json.Marshal(detail)
	if b == nil {
		b = []byte("{}")
	}
	_, _ = q.Exec(ctx, `INSERT INTO security_events (user_id, kind, ip, detail) VALUES ($1,$2,$3,$4)`, userID, kind, httpx.ClientIP(ctx), b)
}

func (s *Service) global(ctx context.Context, fn func(tx pgx.Tx) error) error {
	return s.db.Tx(ctx, database.Scope{}, fn)
}

// ---- registration and login ------------------------------------------------------------------

type RegisterInput struct {
	Email    string `json:"email"`
	Password string `json:"password"`
	FullName string `json:"full_name"`
	// The three acknowledgements are required and recorded against the versions shown. Marketing
	// is optional and separate: declining it never limits the account.
	AcceptTerms               bool `json:"accept_terms"`
	AcknowledgePrivacy        bool `json:"acknowledge_privacy"`
	AcknowledgeFutureServices bool `json:"acknowledge_future_services"`
	MarketingOptIn            bool `json:"marketing_opt_in"`
	// DocumentIDs are the versions the form showed. If one is no longer current the registration
	// is refused so the person can read the new wording. Empty means the current versions.
	DocumentIDs []uuid.UUID `json:"document_ids"`
}

func (in *RegisterInput) Validate() map[string]string {
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))
	v := validate.V{}
	v.Required("email", in.Email)
	v.Email("email", in.Email)
	v.Required("full_name", in.FullName)
	v.MaxLen("full_name", in.FullName, 120)
	if p := PasswordProblem(in.Password, in.Email); p != "" {
		v.Add("password", p)
	}
	if !in.AcceptTerms {
		v.Add("accept_terms", "accept the Terms and Conditions to create an account")
	}
	if !in.AcknowledgePrivacy {
		v.Add("acknowledge_privacy", "confirm you have read the Privacy Policy")
	}
	if !in.AcknowledgeFutureServices {
		v.Add("acknowledge_future_services", "confirm you have read how financial intelligence and funding services will work")
	}
	return v.Result()
}

func (s *Service) Register(ctx context.Context, in RegisterInput, ua string) (*AuthResult, error) {
	var res *AuthResult
	err := s.global(ctx, func(tx pgx.Tx) error {
		u, err := database.One[User](tx.Query(ctx, `
			INSERT INTO users (email, full_name, password_hash) VALUES ($1,$2,$3)
			RETURNING id, email, full_name, mfa_enabled, platform_admin, last_login_at, created_at`,
			in.Email, strings.TrimSpace(in.FullName), HashPassword(in.Password)))
		if database.IsUnique(err, "") {
			return httpx.Conflict("email_taken", "an account with this email already exists; sign in instead")
		}
		if err != nil {
			return err
		}
		s.event(ctx, tx, &u.ID, "user.registered", nil)
		if err := billing.StartTrial(ctx, tx, u.ID); err != nil {
			return err
		}
		if err := privacy.RecordRegistration(ctx, tx, u.ID, in.DocumentIDs, in.MarketingOptIn, ua); err != nil {
			return err
		}
		t, err := s.newSession(ctx, tx, u.ID, false, ua)
		if err != nil {
			return err
		}
		res = &AuthResult{User: &u, tokens: t}
		return nil
	})
	return res, err
}

type LoginInput struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

func (in *LoginInput) Validate() map[string]string {
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))
	v := validate.V{}
	v.Required("email", in.Email)
	v.Required("password", in.Password)
	return v.Result()
}

var errBadLogin = httpx.E(http.StatusUnauthorized, "invalid_credentials", "email or password is incorrect")

func (s *Service) Login(ctx context.Context, in LoginInput, ua string) (*AuthResult, error) {
	var res *AuthResult
	var loginErr error
	err := s.global(ctx, func(tx pgx.Tx) error {
		var id uuid.UUID
		var hash string
		var mfa bool
		var failures int
		var locked *time.Time
		err := tx.QueryRow(ctx, `SELECT id, password_hash, mfa_enabled, failed_logins, locked_until FROM users WHERE email = $1 FOR UPDATE`, in.Email).
			Scan(&id, &hash, &mfa, &failures, &locked)
		if database.NotFound(err) {
			CheckPassword(dummyHash, in.Password)
			s.event(ctx, tx, nil, "login.unknown_email", map[string]any{"email_domain": domain(in.Email)})
			loginErr = errBadLogin
			return nil
		}
		if err != nil {
			return err
		}
		if locked != nil && locked.After(time.Now()) {
			loginErr = httpx.E(http.StatusTooManyRequests, "account_locked", "too many failed attempts; try again after %s or reset your password", locked.Format("15:04"))
			return nil
		}
		if !CheckPassword(hash, in.Password) {
			failures++
			var lockUntil *time.Time
			if failures >= maxFailures {
				t := time.Now().Add(lockFor)
				lockUntil, failures = &t, 0
				s.event(ctx, tx, &id, "login.locked", nil)
			}
			if _, err := tx.Exec(ctx, `UPDATE users SET failed_logins = $2, locked_until = $3 WHERE id = $1`, id, failures, lockUntil); err != nil {
				return err
			}
			s.event(ctx, tx, &id, "login.failed", nil)
			loginErr = errBadLogin
			return nil
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1`, id); err != nil {
			return err
		}
		if mfa {
			res = &AuthResult{MFARequired: true, MFAToken: signToken(s.cfg.AppSecret, claims{Purpose: "mfa", UserID: id, Expires: time.Now().Add(5 * time.Minute)})}
			return nil
		}
		return s.completeLogin(ctx, tx, id, ua, false, &res)
	})
	if err != nil {
		return nil, err
	}
	return res, loginErr
}

// completeLogin opens the session. secondFactor records that the user typed a TOTP code.
func (s *Service) completeLogin(ctx context.Context, tx pgx.Tx, userID uuid.UUID, ua string, secondFactor bool, res **AuthResult) error {
	u, err := database.One[User](tx.Query(ctx, `
		UPDATE users SET last_login_at = now() WHERE id = $1
		RETURNING id, email, full_name, mfa_enabled, platform_admin, last_login_at, created_at`, userID))
	if err != nil {
		return err
	}
	t, err := s.newSession(ctx, tx, userID, secondFactor, ua)
	if err != nil {
		return err
	}
	s.event(ctx, tx, &userID, "login.succeeded", nil)
	*res = &AuthResult{User: &u, tokens: t}
	return nil
}

type MFAVerifyInput struct {
	MFAToken string `json:"mfa_token"`
	Code     string `json:"code"`
}

func (s *Service) VerifyMFA(ctx context.Context, in MFAVerifyInput, ua string) (*AuthResult, error) {
	c, ok := parseToken(s.cfg.AppSecret, in.MFAToken, "mfa")
	if !ok {
		return nil, httpx.E(http.StatusUnauthorized, "mfa_expired", "the sign-in attempt expired; sign in again")
	}
	var res *AuthResult
	var verr error
	err := s.global(ctx, func(tx pgx.Tx) error {
		var sealed []byte
		if err := tx.QueryRow(ctx, `SELECT mfa_secret_enc FROM users WHERE id = $1 AND mfa_enabled`, c.UserID).Scan(&sealed); err != nil {
			return err
		}
		secret, err := s.sealer.Open(sealed)
		if err != nil {
			return err
		}
		if !validTOTP(string(secret), in.Code) {
			s.event(ctx, tx, &c.UserID, "mfa.failed", nil)
			verr = httpx.E(http.StatusUnauthorized, "invalid_code", "that code is not valid; check your authenticator app")
			return nil
		}
		return s.completeLogin(ctx, tx, c.UserID, ua, true, &res)
	})
	if err != nil {
		return nil, err
	}
	return res, verr
}

func validTOTP(secret, code string) bool {
	ok, err := totp.ValidateCustom(strings.ReplaceAll(code, " ", ""), secret, time.Now(), totp.ValidateOpts{
		Period: 30, Skew: 1, Digits: otp.DigitsSix, Algorithm: otp.AlgorithmSHA1,
	})
	return err == nil && ok
}

func domain(email string) string {
	_, d, _ := strings.Cut(email, "@")
	return d
}

// ---- sessions --------------------------------------------------------------------------------

// newSession opens a session. Every session is complete (mfa_verified); secondFactor says whether
// it was opened with the TOTP code, which the platform console requires.
func (s *Service) newSession(ctx context.Context, tx pgx.Tx, userID uuid.UUID, secondFactor bool, ua string) (*Tokens, error) {
	refresh := crypto.Token(32)
	exp := time.Now().Add(s.cfg.RefreshTokenTTL)
	var sid uuid.UUID
	if len(ua) > 300 {
		ua = ua[:300]
	}
	err := tx.QueryRow(ctx, `
		INSERT INTO sessions (user_id, refresh_token_hash, mfa_verified, second_factor, ip, user_agent, expires_at)
		VALUES ($1,$2,true,$3,$4,$5,$6) RETURNING id`,
		userID, crypto.Hash(refresh), secondFactor, httpx.ClientIP(ctx), ua, exp).Scan(&sid)
	if err != nil {
		return nil, err
	}
	return s.tokens(sid, userID, refresh, exp), nil
}

func (s *Service) tokens(sid, uid uuid.UUID, refresh string, refreshExp time.Time) *Tokens {
	aexp := time.Now().Add(s.cfg.AccessTokenTTL)
	return &Tokens{
		AccessToken:      signToken(s.cfg.AppSecret, claims{Purpose: "access", SessionID: sid, UserID: uid, Expires: aexp}),
		AccessExpiresAt:  aexp,
		RefreshToken:     sid.String() + "." + refresh,
		RefreshExpiresAt: refreshExp,
	}
}

// Refresh rotates the refresh token. Presenting a token that was already rotated means it was
// copied: the whole session is revoked.
func (s *Service) Refresh(ctx context.Context, token string) (*Tokens, error) {
	sidStr, secret, ok := strings.Cut(token, ".")
	sid, err := uuid.Parse(sidStr)
	if !ok || err != nil {
		return nil, httpx.Unauthorized
	}
	var out *Tokens
	var authErr error
	err = s.global(ctx, func(tx pgx.Tx) error {
		var uid uuid.UUID
		var current, previous []byte
		var exp time.Time
		var revoked *time.Time
		err := tx.QueryRow(ctx, `SELECT user_id, refresh_token_hash, previous_refresh_hash, expires_at, revoked_at FROM sessions WHERE id = $1 FOR UPDATE`, sid).
			Scan(&uid, &current, &previous, &exp, &revoked)
		if database.NotFound(err) {
			authErr = httpx.Unauthorized
			return nil
		}
		if err != nil {
			return err
		}
		h := crypto.Hash(secret)
		if revoked != nil || time.Now().After(exp) {
			authErr = httpx.Unauthorized
			return nil
		}
		if previous != nil && string(previous) == string(h) {
			if _, err := tx.Exec(ctx, `UPDATE sessions SET revoked_at = now(), revoked_reason = 'refresh_reuse' WHERE id = $1`, sid); err != nil {
				return err
			}
			s.event(ctx, tx, &uid, "session.refresh_reuse", map[string]any{"session_id": sid})
			authErr = httpx.Unauthorized
			return nil
		}
		if string(current) != string(h) {
			authErr = httpx.Unauthorized
			return nil
		}
		next := crypto.Token(32)
		if _, err := tx.Exec(ctx, `UPDATE sessions SET refresh_token_hash = $2, previous_refresh_hash = $3, last_seen_at = now() WHERE id = $1`,
			sid, crypto.Hash(next), current); err != nil {
			return err
		}
		out = s.tokens(sid, uid, next, exp)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, authErr
}

func (s *Service) Logout(ctx context.Context, sid uuid.UUID) error {
	return s.global(ctx, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE sessions SET revoked_at = now(), revoked_reason = 'logout' WHERE id = $1 AND revoked_at IS NULL`, sid)
		return err
	})
}

// Authenticate resolves an access token to a principal (without a business yet).
func (s *Service) Authenticate(ctx context.Context, token string) (*authz.Principal, error) {
	c, ok := parseToken(s.cfg.AppSecret, token, "access")
	if !ok {
		return nil, httpx.Unauthorized
	}
	var email string
	var lastSeen time.Time
	var second, admin bool
	err := s.db.Pool.QueryRow(ctx, `
		SELECT u.email, s.last_seen_at, u.mfa_enabled AND s.second_factor,
		       u.platform_admin
		FROM sessions s JOIN users u ON u.id = s.user_id
		WHERE s.id = $1 AND s.user_id = $2 AND s.revoked_at IS NULL AND s.expires_at > now() AND s.mfa_verified`,
		c.SessionID, c.UserID).Scan(&email, &lastSeen, &second, &admin)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, httpx.Unauthorized
		}
		return nil, err
	}
	if time.Since(lastSeen) > 5*time.Minute {
		_, _ = s.db.Pool.Exec(ctx, `UPDATE sessions SET last_seen_at = now() WHERE id = $1`, c.SessionID)
	}
	return &authz.Principal{UserID: c.UserID, SessionID: c.SessionID, Email: email, SecondFactor: second, PlatformAdmin: admin}, nil
}

// ---- password recovery -----------------------------------------------------------------------

func (s *Service) ForgotPassword(ctx context.Context, email string) error {
	email = strings.ToLower(strings.TrimSpace(email))
	var msg *mailer.Message
	err := s.global(ctx, func(tx pgx.Tx) error {
		var uid uuid.UUID
		err := tx.QueryRow(ctx, `SELECT id FROM users WHERE email = $1`, email).Scan(&uid)
		if database.NotFound(err) {
			return nil // do not reveal whether the account exists
		}
		if err != nil {
			return err
		}
		tok := crypto.Token(32)
		if _, err := tx.Exec(ctx, `INSERT INTO password_resets (user_id, token_hash, expires_at) VALUES ($1,$2, now() + interval '1 hour')`, uid, crypto.Hash(tok)); err != nil {
			return err
		}
		s.event(ctx, tx, &uid, "password.reset_requested", nil)
		m := mailer.Email{
			Site:      s.cfg.PublicURL,
			Preheader: "Choose a new password. The link works once, within the hour.",
			Eyebrow:   "Account security",
			Title:     "Reset your password",
			Lead: []string{
				"Someone asked to reset the password for " + email + ". If it was you, choose a new password below. The link works once, within the hour.",
				"A new password also signs you out on every other device.",
			},
			Button: &mailer.Button{Label: "Choose a new password", URL: s.cfg.PublicURL + "/reset-password?token=" + tok, Fallback: true},
			Note:   "If you did not ask for this, ignore this email. Your password has not changed, and it cannot be changed without this link.",
			Footer: "Sent to " + email + " because a password reset was requested on Mind your Business.",
		}.Message(email, "Reset your password for Mind your Business")
		msg = &m
		return nil
	})
	if err != nil || msg == nil {
		return err
	}
	return s.mail.Send(ctx, *msg)
}

type ResetInput struct {
	Token    string `json:"token"`
	Password string `json:"password"`
}

func (s *Service) ResetPassword(ctx context.Context, in ResetInput) error {
	var verr error
	err := s.global(ctx, func(tx pgx.Tx) error {
		var id, uid uuid.UUID
		var email string
		err := tx.QueryRow(ctx, `
			SELECT r.id, r.user_id, u.email FROM password_resets r JOIN users u ON u.id = r.user_id
			WHERE r.token_hash = $1 AND r.used_at IS NULL AND r.expires_at > now() FOR UPDATE`, crypto.Hash(in.Token)).Scan(&id, &uid, &email)
		if database.NotFound(err) {
			verr = httpx.BadRequest("invalid_token", "this reset link is invalid or has expired; request a new one")
			return nil
		}
		if err != nil {
			return err
		}
		if p := PasswordProblem(in.Password, email); p != "" {
			verr = httpx.Invalid(map[string]string{"password": p})
			return nil
		}
		if _, err := tx.Exec(ctx, `UPDATE password_resets SET used_at = now() WHERE id = $1`, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1`, uid, HashPassword(in.Password)); err != nil {
			return err
		}
		// A reset signs out everywhere.
		if _, err := tx.Exec(ctx, `UPDATE sessions SET revoked_at = now(), revoked_reason = 'password_reset' WHERE user_id = $1 AND revoked_at IS NULL`, uid); err != nil {
			return err
		}
		s.event(ctx, tx, &uid, "password.reset", nil)
		return nil
	})
	if err != nil {
		return err
	}
	return verr
}

// ---- profile, MFA, sessions ------------------------------------------------------------------

// CurrentUser is the signed-in person with what the app shell needs on every page, so the
// shell does not make separate requests for it.
type CurrentUser struct {
	User
	// PolicyUpdatesPending counts current legal documents the person has not acknowledged.
	PolicyUpdatesPending int               `json:"policy_updates_pending"`
	Features             privacy.Features `json:"features"`
}

func (s *Service) Me(ctx context.Context, p *authz.Principal) (*CurrentUser, error) {
	out := &CurrentUser{Features: privacy.FeaturesOf(s.cfg.Features)}
	err := s.db.Tx(ctx, p.Scope(), func(tx pgx.Tx) error {
		u, err := database.One[User](tx.Query(ctx, `SELECT id, email, full_name, mfa_enabled, platform_admin, last_login_at, created_at FROM users WHERE id = $1`, p.UserID))
		if err != nil {
			return err
		}
		out.User = u
		pending, err := privacy.PendingDocuments(ctx, tx, p.UserID)
		out.PolicyUpdatesPending = len(pending)
		return err
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

type MFASetup struct {
	Secret     string `json:"secret"`
	OTPAuthURL string `json:"otpauth_url"`
}

func (s *Service) SetupMFA(ctx context.Context, p *authz.Principal) (*MFASetup, error) {
	key, err := totp.Generate(totp.GenerateOpts{Issuer: "Mind your Business", AccountName: p.Email})
	if err != nil {
		return nil, err
	}
	err = s.global(ctx, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `UPDATE users SET mfa_secret_enc = $2 WHERE id = $1 AND NOT mfa_enabled`, p.UserID, s.sealer.Seal([]byte(key.Secret())))
		if err == nil && tag.RowsAffected() == 0 {
			return httpx.Conflict("mfa_enabled", "two-factor authentication is already on; turn it off first to change devices")
		}
		return err
	})
	if err != nil {
		return nil, err
	}
	return &MFASetup{Secret: key.Secret(), OTPAuthURL: key.URL()}, nil
}

func (s *Service) EnableMFA(ctx context.Context, p *authz.Principal, code string) error {
	return s.global(ctx, func(tx pgx.Tx) error {
		var sealed []byte
		if err := tx.QueryRow(ctx, `SELECT mfa_secret_enc FROM users WHERE id = $1 AND mfa_secret_enc IS NOT NULL`, p.UserID).Scan(&sealed); err != nil {
			if database.NotFound(err) {
				return httpx.Unprocessable("mfa_not_set_up", "start two-factor setup first")
			}
			return err
		}
		secret, err := s.sealer.Open(sealed)
		if err != nil {
			return err
		}
		if !validTOTP(string(secret), code) {
			return httpx.Unprocessable("invalid_code", "that code is not valid; check the time on your phone and try again")
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET mfa_enabled = true WHERE id = $1`, p.UserID); err != nil {
			return err
		}
		// Other sessions were not verified with the second factor. This one has just proved it.
		if _, err := tx.Exec(ctx, `UPDATE sessions SET revoked_at = now(), revoked_reason = 'mfa_enabled' WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`, p.UserID, p.SessionID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE sessions SET second_factor = true WHERE id = $1`, p.SessionID); err != nil {
			return err
		}
		s.event(ctx, tx, &p.UserID, "mfa.enabled", nil)
		return nil
	})
}

func (s *Service) DisableMFA(ctx context.Context, p *authz.Principal, password, code string) error {
	return s.global(ctx, func(tx pgx.Tx) error {
		var hash string
		var sealed []byte
		if err := tx.QueryRow(ctx, `SELECT password_hash, mfa_secret_enc FROM users WHERE id = $1 AND mfa_enabled`, p.UserID).Scan(&hash, &sealed); err != nil {
			if database.NotFound(err) {
				return httpx.Unprocessable("mfa_not_enabled", "two-factor authentication is not on")
			}
			return err
		}
		secret, err := s.sealer.Open(sealed)
		if err != nil {
			return err
		}
		if !CheckPassword(hash, password) || !validTOTP(string(secret), code) {
			return httpx.Unprocessable("invalid_credentials", "password or code is incorrect")
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET mfa_enabled = false, mfa_secret_enc = NULL WHERE id = $1`, p.UserID); err != nil {
			return err
		}
		s.event(ctx, tx, &p.UserID, "mfa.disabled", nil)
		return nil
	})
}

func (s *Service) ChangePassword(ctx context.Context, p *authz.Principal, current, next string) error {
	return s.global(ctx, func(tx pgx.Tx) error {
		var hash string
		if err := tx.QueryRow(ctx, `SELECT password_hash FROM users WHERE id = $1`, p.UserID).Scan(&hash); err != nil {
			return err
		}
		if !CheckPassword(hash, current) {
			return httpx.Unprocessable("invalid_credentials", "current password is incorrect")
		}
		if prob := PasswordProblem(next, p.Email); prob != "" {
			return httpx.Invalid(map[string]string{"new_password": prob})
		}
		if _, err := tx.Exec(ctx, `UPDATE users SET password_hash = $2 WHERE id = $1`, p.UserID, HashPassword(next)); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE sessions SET revoked_at = now(), revoked_reason = 'password_changed' WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`, p.UserID, p.SessionID); err != nil {
			return err
		}
		s.event(ctx, tx, &p.UserID, "password.changed", nil)
		return nil
	})
}

type SessionInfo struct {
	ID         uuid.UUID `json:"id" db:"id"`
	IP         *string   `json:"ip" db:"ip"`
	UserAgent  *string   `json:"user_agent" db:"user_agent"`
	CreatedAt  time.Time `json:"created_at" db:"created_at"`
	LastSeenAt time.Time `json:"last_seen_at" db:"last_seen_at"`
	Current    bool      `json:"current" db:"current"`
}

func (s *Service) Sessions(ctx context.Context, p *authz.Principal) ([]SessionInfo, error) {
	return database.Collect[SessionInfo](s.db.Pool.Query(ctx, `
		SELECT id, ip, user_agent, created_at, last_seen_at, id = $2 AS current FROM sessions
		WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`, p.UserID, p.SessionID))
}

func (s *Service) RevokeSession(ctx context.Context, p *authz.Principal, sid uuid.UUID) error {
	tag, err := s.db.Pool.Exec(ctx, `UPDATE sessions SET revoked_at = now(), revoked_reason = 'revoked_by_user' WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL`, sid, p.UserID)
	if err == nil && tag.RowsAffected() == 0 {
		return httpx.NotFound("session")
	}
	return err
}
