package business

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/crypto"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct {
	db  *database.DB
	svc *Service
}

func NewHandler(db *database.DB, svc *Service) *Handler { return &Handler{db: db, svc: svc} }

// UserRoutes need a session but no business.
func (h *Handler) UserRoutes(r chi.Router) {
	r.Get("/businesses", h.list)
	r.Post("/businesses", h.create)
	r.Post("/invitations/accept", h.accept)
	r.Get("/permissions", h.catalog)
}

// Routes are mounted under /businesses/{businessID} behind Membership.
func (h *Handler) Routes(r chi.Router) {
	r.Get("/", h.get)
	r.With(authz.Require(authz.BusinessManage)).Patch("/", h.update)
	r.With(authz.Require(authz.MembersView)).Get("/members", h.members)
	r.With(authz.Require(authz.MembersManage)).Patch("/members/{userID}", h.updateMember)
	r.With(authz.Require(authz.MembersManage)).Delete("/members/{userID}", h.removeMember)
	r.With(authz.Require(authz.MembersManage)).Get("/invitations", h.invitations)
	r.With(authz.Require(authz.MembersManage)).Post("/invitations", h.invite)
	r.With(authz.Require(authz.MembersManage)).Delete("/invitations/{invitationID}", h.revokeInvite)
	r.With(authz.Require(authz.MembersView)).Get("/roles", h.roles)
	r.With(authz.Require(authz.MembersManage)).Put("/roles/{role}", h.setRole)
	r.With(authz.Require(authz.AuditView)).Get("/audit-logs", h.auditLogs)
	r.Get("/subscription", h.subscription)
	r.Get("/notifications", h.notifications)
	r.Post("/notifications/read", h.readNotifications)
}

func (h *Handler) catalog(w http.ResponseWriter, r *http.Request) {
	httpx.JSON(w, 200, map[string]any{"permissions": authz.Catalog, "roles": authz.Roles})
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	bs, err := h.svc.List(r.Context(), authz.From(r.Context()))
	httpx.Respond(w, r, 200, httpx.List[Business]{Data: bs}, err)
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	var in CreateInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	b, err := h.svc.Create(r.Context(), authz.From(r.Context()), in)
	if b != nil {
		b.Permissions = (&authz.Principal{Role: "owner"}).PermissionList()
	}
	httpx.Respond(w, r, 201, b, err)
}

func (h *Handler) accept(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Token string `json:"token"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	b, err := h.svc.Accept(r.Context(), authz.From(r.Context()), in.Token)
	httpx.Respond(w, r, 200, b, err)
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Business, error) {
		b, err := h.svc.get(ctx, tx, p.BusinessID)
		if b != nil {
			b.Permissions = p.PermissionList()
		}
		return b, err
	})
}

type UpdateInput struct {
	Slug                  *string   `json:"slug"`
	LegalName             *string   `json:"legal_name"`
	TradingName           *string   `json:"trading_name"`
	RegistrationNumber    *string   `json:"registration_number"`
	VATRegistered         *bool     `json:"vat_registered"`
	VATNumber             *string   `json:"vat_number"`
	FinancialYearEndMonth *int      `json:"financial_year_end_month"`
	Industry              *string   `json:"industry"`
	Email                 *string   `json:"email"`
	Phone                 *string   `json:"phone"`
	Address               *string   `json:"address"`
	Settings              *Settings `json:"settings"`
}

func (in UpdateInput) Validate() map[string]string {
	v := validate.V{}
	if in.Slug != nil && !ValidSlug(strings.ToLower(strings.TrimSpace(*in.Slug))) {
		v.Add("slug", "use 3 to 50 lower-case letters, digits and hyphens, starting and ending with a letter or digit")
	}
	if in.LegalName != nil {
		v.Required("legal_name", *in.LegalName)
	}
	if in.VATNumber != nil {
		v.VATNumber("vat_number", *in.VATNumber)
	}
	if in.FinancialYearEndMonth != nil && (*in.FinancialYearEndMonth < 1 || *in.FinancialYearEndMonth > 12) {
		v.Add("financial_year_end_month", "must be 1 to 12")
	}
	if in.Email != nil {
		v.Email("email", *in.Email)
	}
	if s := in.Settings; s != nil {
		v.NonNegative("settings.po_approval_threshold_cents", s.POApprovalThresholdCents)
		v.NonNegative("settings.low_cash_threshold_cents", s.LowCashThresholdCents)
		if s.DefaultPaymentTermsDays < 0 || s.DefaultPaymentTermsDays > 365 {
			v.Add("settings.default_payment_terms_days", "must be 0 to 365")
		}
		if s.BankMatchWindowDays < 0 || s.BankMatchWindowDays > 60 {
			v.Add("settings.bank_match_window_days", "must be 0 to 60")
		}
	}
	return v.Result()
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in UpdateInput) (*Business, error) {
		before, err := h.svc.get(ctx, tx, p.BusinessID)
		if err != nil {
			return nil, err
		}
		var settings []byte
		if in.Settings != nil {
			settings, _ = json.Marshal(in.Settings)
		}
		if in.VATRegistered != nil && *in.VATRegistered {
			num := in.VATNumber
			if num == nil {
				num = before.VATNumber
			}
			if num == nil || *num == "" {
				return nil, httpx.Invalid(map[string]string{"vat_number": "is required for a VAT-registered business"})
			}
		}
		_, err = tx.Exec(ctx, `
			UPDATE businesses SET legal_name = coalesce($2, legal_name), trading_name = coalesce($3, trading_name),
			  registration_number = coalesce($4, registration_number), vat_registered = coalesce($5, vat_registered),
			  vat_number = coalesce($6, vat_number), financial_year_end_month = coalesce($7, financial_year_end_month),
			  industry = coalesce($8, industry), email = coalesce($9, email), phone = coalesce($10, phone),
			  address = coalesce($11, address), settings = coalesce($12::jsonb, settings)
			WHERE id = $1`, p.BusinessID, in.LegalName, in.TradingName, in.RegistrationNumber, in.VATRegistered, in.VATNumber,
			in.FinancialYearEndMonth, in.Industry, in.Email, in.Phone, in.Address, settings)
		if err != nil {
			return nil, err
		}
		if in.Slug != nil {
			slug := strings.ToLower(strings.TrimSpace(*in.Slug))
			if _, err := tx.Exec(ctx, `UPDATE businesses SET slug = $2 WHERE id = $1`, p.BusinessID, slug); err != nil {
				if database.IsUnique(err, "businesses_slug") {
					return nil, httpx.Invalid(map[string]string{"slug": "is already taken; try another"})
				}
				return nil, err
			}
		}
		after, err := h.svc.get(ctx, tx, p.BusinessID)
		if err != nil {
			return nil, err
		}
		after.Permissions = p.PermissionList()
		return after, audit.Record(ctx, tx, "business.update", "business", p.BusinessID.String(), before, after)
	})
}

// ---- members ---------------------------------------------------------------------------------

type Member struct {
	UserID     uuid.UUID  `json:"user_id" db:"user_id"`
	Email      string     `json:"email" db:"email"`
	FullName   string     `json:"full_name" db:"full_name"`
	Role       string     `json:"role" db:"role"`
	Status     string     `json:"status" db:"status"`
	MFAEnabled bool       `json:"mfa_enabled" db:"mfa_enabled"`
	LastLogin  *time.Time `json:"last_login_at" db:"last_login_at"`
	JoinedAt   time.Time  `json:"joined_at" db:"joined_at"`
}

func (h *Handler) members(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Member], error) {
		rows, err := database.Collect[Member](tx.Query(ctx, `
			SELECT m.user_id, u.email, u.full_name, m.role, m.status, u.mfa_enabled, u.last_login_at, m.created_at AS joined_at
			FROM business_members m JOIN users u ON u.id = m.user_id WHERE m.business_id = app_business_id()
			ORDER BY array_position(ARRAY['owner','administrator','manager','finance_manager','accountant','sales','operations','procurement_manager','employee','viewer'], m.role), u.full_name`))
		return httpx.List[Member]{Data: rows}, err
	})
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
	return v.Result()
}

func ownerGuard(ctx context.Context, tx pgx.Tx, p *authz.Principal, target uuid.UUID, currentRole string, newRole *string, removing bool) error {
	becomingOwner := newRole != nil && *newRole == "owner"
	if (currentRole == "owner" || becomingOwner) && p.Role != "owner" {
		return httpx.Forbidden("only an owner can grant or change the owner role")
	}
	leavingOwner := currentRole == "owner" && (removing || (newRole != nil && *newRole != "owner"))
	if leavingOwner {
		var owners int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM business_members WHERE role = 'owner' AND status = 'active'`).Scan(&owners); err != nil {
			return err
		}
		if owners <= 1 {
			return httpx.Unprocessable("last_owner", "a business needs at least one owner; make someone else an owner first")
		}
	}
	return nil
}

func (h *Handler) updateMember(w http.ResponseWriter, r *http.Request) {
	uid, err := web.ID(r, "userID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in MemberUpdate) (map[string]string, error) {
		var role, status string
		if err := tx.QueryRow(ctx, `SELECT role, status FROM business_members WHERE user_id = $1 AND business_id = app_business_id() FOR UPDATE`, uid).Scan(&role, &status); err != nil {
			if database.NotFound(err) {
				return nil, httpx.NotFound("member")
			}
			return nil, err
		}
		suspending := in.Status != nil && *in.Status == "suspended"
		if err := ownerGuard(ctx, tx, p, uid, role, in.Role, suspending); err != nil {
			return nil, err
		}
		if uid == p.UserID && suspending {
			return nil, httpx.Unprocessable("self", "you cannot suspend yourself")
		}
		if _, err := tx.Exec(ctx, `UPDATE business_members SET role = coalesce($2, role), status = coalesce($3, status) WHERE user_id = $1 AND business_id = app_business_id()`, uid, in.Role, in.Status); err != nil {
			return nil, err
		}
		after := map[string]string{"role": role, "status": status}
		if in.Role != nil {
			after["role"] = *in.Role
		}
		if in.Status != nil {
			after["status"] = *in.Status
		}
		return after, audit.Record(ctx, tx, "member.update", "member", uid.String(), map[string]string{"role": role, "status": status}, after)
	})
}

func (h *Handler) removeMember(w http.ResponseWriter, r *http.Request) {
	uid, err := web.ID(r, "userID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, http.StatusNoContent, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		var role string
		if err := tx.QueryRow(ctx, `SELECT role FROM business_members WHERE user_id = $1 AND business_id = app_business_id()`, uid).Scan(&role); err != nil {
			if database.NotFound(err) {
				return nil, httpx.NotFound("member")
			}
			return nil, err
		}
		if err := ownerGuard(ctx, tx, p, uid, role, nil, true); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM business_members WHERE user_id = $1 AND business_id = app_business_id()`, uid); err != nil {
			return nil, err
		}
		return nil, audit.Record(ctx, tx, "member.remove", "member", uid.String(), map[string]string{"role": role}, nil)
	})
}

// ---- invitations -----------------------------------------------------------------------------

type Invitation struct {
	ID         uuid.UUID  `json:"id" db:"id"`
	Email      string     `json:"email" db:"email"`
	Role       string     `json:"role" db:"role"`
	ExpiresAt  time.Time  `json:"expires_at" db:"expires_at"`
	AcceptedAt *time.Time `json:"accepted_at" db:"accepted_at"`
	CreatedAt  time.Time  `json:"created_at" db:"created_at"`
	InvitedBy  string     `json:"invited_by" db:"invited_by"`
}

func (h *Handler) invitations(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Invitation], error) {
		rows, err := database.Collect[Invitation](tx.Query(ctx, `
			SELECT i.id, i.email, i.role, i.expires_at, i.accepted_at, i.created_at, u.full_name AS invited_by
			FROM invitations i JOIN users u ON u.id = i.created_by
			WHERE i.revoked_at IS NULL AND i.accepted_at IS NULL AND i.expires_at > now() ORDER BY i.created_at DESC`))
		return httpx.List[Invitation]{Data: rows}, err
	})
}

type InviteInput struct {
	Email string `json:"email"`
	Role  string `json:"role"`
}

func (in *InviteInput) Validate() map[string]string {
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))
	v := validate.V{}
	v.Required("email", in.Email)
	v.Email("email", in.Email)
	v.OneOf("role", in.Role, authz.Roles...)
	return v.Result()
}

func (h *Handler) invite(w http.ResponseWriter, r *http.Request) {
	var in InviteInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var token, bizName string
	web.Tx(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Invitation, error) {
		if in.Role == "owner" && p.Role != "owner" {
			return nil, httpx.Forbidden("only an owner can invite another owner")
		}
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM business_members m JOIN users u ON u.id = m.user_id
			WHERE m.business_id = app_business_id() AND u.email = $1)`, in.Email).Scan(&exists); err != nil {
			return nil, err
		}
		if exists {
			return nil, httpx.Conflict("already_member", "%s is already a member", in.Email)
		}
		var secret string
		token, secret = inviteToken(p.BusinessID)
		inv, err := database.One[Invitation](tx.Query(ctx, `
			INSERT INTO invitations (business_id, email, role, token_hash, expires_at, created_by)
			VALUES ($1,$2,$3,$4, now() + interval '7 days', $5)
			RETURNING id, email, role, expires_at, accepted_at, created_at, (SELECT full_name FROM users WHERE id = $5) AS invited_by`,
			p.BusinessID, in.Email, in.Role, crypto.Hash(secret), p.UserID))
		if err != nil {
			return nil, err
		}
		if err := tx.QueryRow(ctx, `SELECT coalesce(trading_name, legal_name) FROM businesses WHERE id = app_business_id()`).Scan(&bizName); err != nil {
			return nil, err
		}
		if err := h.svc.sendInvite(ctx, in.Email, bizName, inv.InvitedBy, token); err != nil {
			return nil, err
		}
		return &inv, audit.Record(ctx, tx, "member.invite", "invitation", inv.ID.String(), nil, map[string]string{"email": in.Email, "role": in.Role})
	})
}

func (h *Handler) revokeInvite(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "invitationID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, http.StatusNoContent, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		tag, err := tx.Exec(ctx, `UPDATE invitations SET revoked_at = now() WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL`, id)
		if err == nil && tag.RowsAffected() == 0 {
			return nil, httpx.NotFound("invitation")
		}
		if err != nil {
			return nil, err
		}
		return nil, audit.Record(ctx, tx, "member.invite_revoke", "invitation", id.String(), nil, nil)
	})
}

// ---- roles -----------------------------------------------------------------------------------

type RoleGrants struct {
	Role        string   `json:"role"`
	Permissions []string `json:"permissions"`
	Editable    bool     `json:"editable"`
}

func (h *Handler) roles(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[RoleGrants], error) {
		grants := map[string][]string{}
		rows, err := tx.Query(ctx, `SELECT role, permission FROM role_permissions ORDER BY role, permission`)
		if err != nil {
			return httpx.List[RoleGrants]{}, err
		}
		defer rows.Close()
		for rows.Next() {
			var role, perm string
			if err := rows.Scan(&role, &perm); err != nil {
				return httpx.List[RoleGrants]{}, err
			}
			grants[role] = append(grants[role], perm)
		}
		out := []RoleGrants{}
		for _, role := range authz.Roles {
			g := grants[role]
			if role == "owner" {
				g = (&authz.Principal{Role: "owner"}).PermissionList()
			}
			if g == nil {
				g = []string{}
			}
			out = append(out, RoleGrants{Role: role, Permissions: g, Editable: role != "owner"})
		}
		return httpx.List[RoleGrants]{Data: out}, rows.Err()
	})
}

func (h *Handler) setRole(w http.ResponseWriter, r *http.Request) {
	role := chi.URLParam(r, "role")
	if !slices.Contains(authz.Roles, role) || role == "owner" {
		httpx.Fail(w, r, httpx.Unprocessable("invalid_role", "that role cannot be edited"))
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in struct {
		Permissions []string `json:"permissions"`
	}) (RoleGrants, error) {
		valid := map[string]bool{}
		for _, c := range authz.Catalog {
			valid[string(c.Permission)] = true
		}
		for _, perm := range in.Permissions {
			if !valid[perm] {
				return RoleGrants{}, httpx.Invalid(map[string]string{"permissions": "unknown permission " + perm})
			}
		}
		if role == p.Role && !slices.Contains(in.Permissions, string(authz.MembersManage)) {
			return RoleGrants{}, httpx.Unprocessable("lockout", "you would remove your own ability to manage members")
		}
		var before []string
		if err := tx.QueryRow(ctx, `SELECT coalesce(array_agg(permission ORDER BY permission), '{}') FROM role_permissions WHERE role = $1`, role).Scan(&before); err != nil {
			return RoleGrants{}, err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM role_permissions WHERE role = $1`, role); err != nil {
			return RoleGrants{}, err
		}
		for _, perm := range in.Permissions {
			if _, err := tx.Exec(ctx, `INSERT INTO role_permissions (business_id, role, permission) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, p.BusinessID, role, perm); err != nil {
				return RoleGrants{}, err
			}
		}
		out := RoleGrants{Role: role, Permissions: in.Permissions, Editable: true}
		return out, audit.Record(ctx, tx, "role.update", "role", role, before, in.Permissions)
	})
}

// ---- audit, subscription, notifications ------------------------------------------------------

type AuditEntry struct {
	ID         int64           `json:"id" db:"id"`
	Action     string          `json:"action" db:"action"`
	EntityType string          `json:"entity_type" db:"entity_type"`
	EntityID   *string         `json:"entity_id" db:"entity_id"`
	ActorName  *string         `json:"actor_name" db:"actor_name"`
	Before     json.RawMessage `json:"before" db:"before"`
	After      json.RawMessage `json:"after" db:"after"`
	RequestID  *string         `json:"request_id" db:"request_id"`
	IP         *string         `json:"ip" db:"ip"`
	CreatedAt  time.Time       `json:"created_at" db:"created_at"`
}

func (h *Handler) auditLogs(w http.ResponseWriter, r *http.Request) {
	limit, err := web.QInt(r, "limit", 100, 1, 500)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	entity := web.QString(r, "entity_type")
	entityID := web.QString(r, "entity_id")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[AuditEntry], error) {
		rows, err := database.Collect[AuditEntry](tx.Query(ctx, `
			SELECT a.id, a.action, a.entity_type, a.entity_id, u.full_name AS actor_name, a.before, a.after, a.request_id, a.ip, a.created_at
			FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
			WHERE ($1 = '' OR a.entity_type = $1) AND ($2 = '' OR a.entity_id = $2)
			ORDER BY a.id DESC LIMIT $3`, entity, entityID, limit))
		return httpx.List[AuditEntry]{Data: rows}, err
	})
}

type Subscription struct {
	Plan             string     `json:"plan" db:"plan"`
	Status           string     `json:"status" db:"status"`
	TrialEndsAt      *time.Time `json:"trial_ends_at" db:"trial_ends_at"`
	CurrentPeriodEnd *time.Time `json:"current_period_end" db:"current_period_end"`
	MonthlyFeeCents  int64      `json:"monthly_fee_cents" db:"-"`
	// PaymentReference is what the business puts on its EFT so the payment can be matched.
	PaymentReference string        `json:"payment_reference" db:"payment_reference"`
	SuspendedAt      *time.Time    `json:"suspended_at" db:"suspended_at"`
	SuspendedReason  *string       `json:"suspended_reason" db:"suspended_reason"`
	EFT              *config.EFT   `json:"eft" db:"-"`
	Payments         []PlanPayment `json:"payments" db:"-"`
}

// PlanPayment is a subscription payment the platform recorded for this business.
type PlanPayment struct {
	ID          uuid.UUID `json:"id" db:"id"`
	AmountCents int64     `json:"amount_cents" db:"amount_cents"`
	PaidOn      string    `json:"paid_on" db:"paid_on"`
	Method      string    `json:"method" db:"method"`
	Reference   *string   `json:"reference" db:"reference"`
	Months      int       `json:"months" db:"months"`
	PeriodStart string    `json:"period_start" db:"period_start"`
	PeriodEnd   string    `json:"period_end" db:"period_end"`
	CreatedAt   time.Time `json:"created_at" db:"created_at"`
}

// Plans are the pricing hypothesis from the MVP brief, to be validated with pilot customers.
var Plans = map[string]int64{"essential": 49900, "growth": 99900, "professional": 199900, "business_plus": 349900}

// PlanOrder lists the plans from smallest to largest.
var PlanOrder = []string{"essential", "growth", "professional", "business_plus"}

func (h *Handler) subscription(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Subscription, error) {
		s, err := database.One[Subscription](tx.Query(ctx, `
			SELECT s.plan, s.status, s.trial_ends_at, s.current_period_end, b.payment_reference, b.suspended_at, b.suspended_reason
			FROM subscriptions s JOIN businesses b ON b.id = s.business_id WHERE s.business_id = app_business_id()`))
		if err != nil {
			return s, err
		}
		s.MonthlyFeeCents = Plans[s.Plan]
		if h.svc.cfg.EFT.Configured() {
			eft := h.svc.cfg.EFT
			s.EFT = &eft
		}
		s.Payments, err = database.Collect[PlanPayment](tx.Query(ctx, `
			SELECT id, amount_cents, paid_on::text, method, reference, months, period_start::text, period_end::text, created_at
			FROM platform_payments ORDER BY paid_on DESC, created_at DESC LIMIT 24`))
		return s, err
	})
}

type Notification struct {
	ID        uuid.UUID  `json:"id" db:"id"`
	Kind      string     `json:"kind" db:"kind"`
	Title     string     `json:"title" db:"title"`
	Body      *string    `json:"body" db:"body"`
	Link      *string    `json:"link" db:"link"`
	ReadAt    *time.Time `json:"read_at" db:"read_at"`
	CreatedAt time.Time  `json:"created_at" db:"created_at"`
}

func (h *Handler) notifications(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Notification], error) {
		rows, err := database.Collect[Notification](tx.Query(ctx, `
			SELECT id, kind, title, body, link, read_at, created_at FROM notifications
			WHERE user_id IS NULL OR user_id = $1 ORDER BY created_at DESC LIMIT 50`, p.UserID))
		return httpx.List[Notification]{Data: rows}, err
	})
}

func (h *Handler) readNotifications(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, http.StatusNoContent, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		_, err := tx.Exec(ctx, `UPDATE notifications SET read_at = now() WHERE read_at IS NULL AND (user_id IS NULL OR user_id = $1)`, p.UserID)
		return nil, err
	})
}

// Notify writes an in-app notification to every active member holding perm.
func Notify(ctx context.Context, tx pgx.Tx, perm authz.Permission, kind, title, body, link string) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO notifications (business_id, user_id, kind, title, body, link)
		SELECT m.business_id, m.user_id, $2, $3, nullif($4,''), nullif($5,'')
		FROM business_members m
		WHERE m.business_id = app_business_id() AND m.status = 'active'
		  AND (m.role = 'owner' OR EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role = m.role AND rp.permission = $1))`,
		string(perm), kind, title, body, link)
	return err
}
