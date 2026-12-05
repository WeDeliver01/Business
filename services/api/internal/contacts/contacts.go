// Package contacts owns customers and suppliers. Their balances are read from open invoices
// and bills; the ledger control accounts carry the same totals.
package contacts

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct{ db *database.DB }

func NewHandler(db *database.DB) *Handler { return &Handler{db: db} }

func (h *Handler) Routes(r chi.Router) {
	// A customer is one shared record: the Business workspace reaches it through CRM permissions
	// and Finance through sales permissions. Balances and credit terms need sales.view.
	r.With(anyOf(authz.SalesView, authz.CRMView)).Get("/customers", h.listCustomers)
	r.With(anyOf(authz.SalesManage, authz.CRMManage)).Post("/customers", h.createCustomer)
	r.With(anyOf(authz.SalesView, authz.CRMView)).Get("/customers/{id}", h.getCustomer)
	r.With(anyOf(authz.SalesManage, authz.CRMManage)).Patch("/customers/{id}", h.updateCustomer)
	r.With(anyOf(authz.PurchasesView, authz.ProcurementView)).Get("/suppliers", h.listSuppliers)
	r.With(anyOf(authz.PurchasesManage, authz.ProcurementManage)).Post("/suppliers", h.createSupplier)
	r.With(anyOf(authz.PurchasesView, authz.ProcurementView)).Get("/suppliers/{id}", h.getSupplier)
	r.With(anyOf(authz.PurchasesManage, authz.ProcurementManage)).Patch("/suppliers/{id}", h.updateSupplier)
}

func anyOf(perms ...authz.Permission) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			p := authz.From(r.Context())
			for _, perm := range perms {
				if p.Can(perm) {
					next.ServeHTTP(w, r)
					return
				}
			}
			httpx.Fail(w, r, httpx.Forbidden("your role does not allow this"))
		})
	}
}

// AnyOf is exported for other modules with the same need.
var AnyOf = anyOf

type Customer struct {
	ID               uuid.UUID `json:"id" db:"id"`
	Name             string    `json:"name" db:"name"`
	Email            *string   `json:"email" db:"email"`
	Phone            *string   `json:"phone" db:"phone"`
	VATNumber        *string   `json:"vat_number" db:"vat_number"`
	BillingAddress   *string   `json:"billing_address" db:"billing_address"`
	PaymentTermsDays int       `json:"payment_terms_days" db:"payment_terms_days"`
	CreditLimitCents *int64    `json:"credit_limit_cents" db:"credit_limit_cents"`
	Notes            *string   `json:"notes" db:"notes"`
	IsActive         bool      `json:"is_active" db:"is_active"`
	OutstandingCents *int64    `json:"outstanding_cents" db:"outstanding_cents"`
	OverdueCents     *int64    `json:"overdue_cents" db:"overdue_cents"`
	CreatedAt        time.Time `json:"created_at" db:"created_at"`
}

// redactFinance hides money owed and credit terms from people without sales.view.
func redactFinance(p *authz.Principal, c *Customer) {
	if !p.Can(authz.SalesView) {
		c.OutstandingCents, c.OverdueCents, c.CreditLimitCents = nil, nil, nil
	}
}

type Supplier struct {
	ID               uuid.UUID `json:"id" db:"id"`
	Name             string    `json:"name" db:"name"`
	Email            *string   `json:"email" db:"email"`
	Phone            *string   `json:"phone" db:"phone"`
	VATNumber        *string   `json:"vat_number" db:"vat_number"`
	Category         *string   `json:"category" db:"category"`
	Address          *string   `json:"address" db:"address"`
	PaymentTermsDays int       `json:"payment_terms_days" db:"payment_terms_days"`
	LeadTimeDays     *int      `json:"lead_time_days" db:"lead_time_days"`
	Notes            *string   `json:"notes" db:"notes"`
	IsActive         bool      `json:"is_active" db:"is_active"`
	OutstandingCents int64     `json:"outstanding_cents" db:"outstanding_cents"`
	OverdueCents     int64     `json:"overdue_cents" db:"overdue_cents"`
	SpendYTDCents    int64     `json:"spend_12m_cents" db:"spend_12m_cents"`
	CreatedAt        time.Time `json:"created_at" db:"created_at"`
}

const customerSelect = `
	SELECT c.id, c.name, c.email, c.phone, c.vat_number, c.billing_address, c.payment_terms_days, c.credit_limit_cents,
	       c.notes, c.is_active, c.created_at,
	       coalesce(sum(i.total_cents - i.amount_paid_cents) FILTER (WHERE i.status IN ('issued','partially_paid')), 0) AS outstanding_cents,
	       coalesce(sum(i.total_cents - i.amount_paid_cents) FILTER (WHERE i.status IN ('issued','partially_paid') AND i.due_date < $1), 0) AS overdue_cents
	FROM customers c LEFT JOIN invoices i ON i.customer_id = c.id`

const supplierSelect = `
	SELECT s.id, s.name, s.email, s.phone, s.vat_number, s.category, s.address, s.payment_terms_days, s.lead_time_days,
	       s.notes, s.is_active, s.created_at,
	       coalesce(sum(b.total_cents - b.amount_paid_cents) FILTER (WHERE b.status IN ('posted','partially_paid')), 0) AS outstanding_cents,
	       coalesce(sum(b.total_cents - b.amount_paid_cents) FILTER (WHERE b.status IN ('posted','partially_paid') AND b.due_date < $1), 0) AS overdue_cents,
	       coalesce(sum(b.total_cents) FILTER (WHERE b.status <> 'void' AND b.status <> 'draft' AND b.bill_date > $1::date - 365), 0) AS spend_12m_cents
	FROM suppliers s LEFT JOIN bills b ON b.supplier_id = s.id`

func (h *Handler) listCustomers(w http.ResponseWriter, r *http.Request) {
	q := web.QString(r, "q")
	all := web.QString(r, "include_archived") == "true"
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Customer], error) {
		rows, err := database.Collect[Customer](tx.Query(ctx, customerSelect+`
			WHERE ($2 OR c.is_active) AND ($3 = '' OR c.name ILIKE '%' || $3 || '%' OR c.email ILIKE '%' || $3 || '%')
			GROUP BY c.id ORDER BY c.name`, web.Today(), all, q))
		for i := range rows {
			redactFinance(p, &rows[i])
		}
		return httpx.List[Customer]{Data: rows}, err
	})
}

func (h *Handler) getCustomer(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Customer, error) {
		c, err := database.One[Customer](tx.Query(ctx, customerSelect+` WHERE c.id = $2 GROUP BY c.id`, web.Today(), id))
		if database.NotFound(err) {
			return c, httpx.NotFound("customer")
		}
		redactFinance(p, &c)
		return c, err
	})
}

type CustomerInput struct {
	Name             *string `json:"name"`
	Email            *string `json:"email"`
	Phone            *string `json:"phone"`
	VATNumber        *string `json:"vat_number"`
	BillingAddress   *string `json:"billing_address"`
	PaymentTermsDays *int    `json:"payment_terms_days"`
	CreditLimitCents *int64  `json:"credit_limit_cents"`
	Notes            *string `json:"notes"`
	IsActive         *bool   `json:"is_active"`
}

// financeAllowed keeps billing terms with Finance: VAT number, payment terms and credit limit
// need sales.manage, so CRM users can keep contact details current without changing them.
func (in CustomerInput) financeAllowed(p *authz.Principal) error {
	if p.Can(authz.SalesManage) {
		return nil
	}
	if in.VATNumber != nil || in.PaymentTermsDays != nil || in.CreditLimitCents != nil {
		return httpx.Forbidden("VAT number, payment terms and credit limit need the sales.manage permission")
	}
	return nil
}

func (in CustomerInput) check(create bool) map[string]string {
	v := validate.V{}
	if create || in.Name != nil {
		if in.Name == nil {
			v.Add("name", "is required")
		} else {
			v.Required("name", *in.Name)
			v.MaxLen("name", *in.Name, 200)
		}
	}
	if in.Email != nil {
		v.Email("email", strings.TrimSpace(*in.Email))
	}
	if in.VATNumber != nil {
		v.VATNumber("vat_number", *in.VATNumber)
	}
	if in.PaymentTermsDays != nil && (*in.PaymentTermsDays < 0 || *in.PaymentTermsDays > 365) {
		v.Add("payment_terms_days", "must be 0 to 365")
	}
	if in.CreditLimitCents != nil {
		v.NonNegative("credit_limit_cents", *in.CreditLimitCents)
	}
	return v.Result()
}

func (h *Handler) createCustomer(w http.ResponseWriter, r *http.Request) {
	var in CustomerInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if f := in.check(true); f != nil {
		httpx.Fail(w, r, httpx.Invalid(f))
		return
	}
	web.Tx(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Customer, error) {
		if err := in.financeAllowed(p); err != nil {
			return Customer{}, err
		}
		terms := 30
		if in.PaymentTermsDays != nil {
			terms = *in.PaymentTermsDays
		}
		var id uuid.UUID
		err := tx.QueryRow(ctx, `INSERT INTO customers (business_id, name, email, phone, vat_number, billing_address, payment_terms_days, credit_limit_cents, notes, created_by, owner_user_id, source)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10,'direct') RETURNING id`, p.BusinessID, strings.TrimSpace(*in.Name), in.Email, in.Phone, in.VATNumber,
			in.BillingAddress, terms, in.CreditLimitCents, in.Notes, p.UserID).Scan(&id)
		if err != nil {
			return Customer{}, err
		}
		c, err := database.One[Customer](tx.Query(ctx, customerSelect+` WHERE c.id = $2 GROUP BY c.id`, web.Today(), id))
		if err != nil {
			return c, err
		}
		if err := audit.Record(ctx, tx, "customer.create", "customer", id.String(), nil, c); err != nil {
			return c, err
		}
		redactFinance(p, &c)
		return c, nil
	})
}

func (h *Handler) updateCustomer(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var in CustomerInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if f := in.check(false); f != nil {
		httpx.Fail(w, r, httpx.Invalid(f))
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Customer, error) {
		before, err := database.One[Customer](tx.Query(ctx, customerSelect+` WHERE c.id = $2 GROUP BY c.id`, web.Today(), id))
		if database.NotFound(err) {
			return before, httpx.NotFound("customer")
		}
		if err != nil {
			return before, err
		}
		if err := in.financeAllowed(p); err != nil {
			return before, err
		}
		_, err = tx.Exec(ctx, `UPDATE customers SET name = coalesce($2, name), email = coalesce($3, email), phone = coalesce($4, phone),
			vat_number = coalesce($5, vat_number), billing_address = coalesce($6, billing_address),
			payment_terms_days = coalesce($7, payment_terms_days), credit_limit_cents = coalesce($8, credit_limit_cents),
			notes = coalesce($9, notes), is_active = coalesce($10, is_active) WHERE id = $1`,
			id, in.Name, in.Email, in.Phone, in.VATNumber, in.BillingAddress, in.PaymentTermsDays, in.CreditLimitCents, in.Notes, in.IsActive)
		if err != nil {
			return before, err
		}
		after, err := database.One[Customer](tx.Query(ctx, customerSelect+` WHERE c.id = $2 GROUP BY c.id`, web.Today(), id))
		if err != nil {
			return after, err
		}
		if err := audit.Record(ctx, tx, "customer.update", "customer", id.String(), before, after); err != nil {
			return after, err
		}
		redactFinance(p, &after)
		return after, nil
	})
}

func (h *Handler) listSuppliers(w http.ResponseWriter, r *http.Request) {
	q := web.QString(r, "q")
	cat := web.QString(r, "category")
	all := web.QString(r, "include_archived") == "true"
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Supplier], error) {
		rows, err := database.Collect[Supplier](tx.Query(ctx, supplierSelect+`
			WHERE ($2 OR s.is_active) AND ($3 = '' OR s.name ILIKE '%' || $3 || '%') AND ($4 = '' OR s.category = $4)
			GROUP BY s.id ORDER BY s.name`, web.Today(), all, q, cat))
		return httpx.List[Supplier]{Data: rows}, err
	})
}

func (h *Handler) getSupplier(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Supplier, error) {
		s, err := database.One[Supplier](tx.Query(ctx, supplierSelect+` WHERE s.id = $2 GROUP BY s.id`, web.Today(), id))
		if database.NotFound(err) {
			return s, httpx.NotFound("supplier")
		}
		return s, err
	})
}

type SupplierInput struct {
	Name             *string `json:"name"`
	Email            *string `json:"email"`
	Phone            *string `json:"phone"`
	VATNumber        *string `json:"vat_number"`
	Category         *string `json:"category"`
	Address          *string `json:"address"`
	PaymentTermsDays *int    `json:"payment_terms_days"`
	LeadTimeDays     *int    `json:"lead_time_days"`
	Notes            *string `json:"notes"`
	IsActive         *bool   `json:"is_active"`
}

func (in SupplierInput) check(create bool) map[string]string {
	v := validate.V{}
	if create || in.Name != nil {
		if in.Name == nil {
			v.Add("name", "is required")
		} else {
			v.Required("name", *in.Name)
		}
	}
	if in.Email != nil {
		v.Email("email", strings.TrimSpace(*in.Email))
	}
	if in.VATNumber != nil {
		v.VATNumber("vat_number", *in.VATNumber)
	}
	if in.PaymentTermsDays != nil && (*in.PaymentTermsDays < 0 || *in.PaymentTermsDays > 365) {
		v.Add("payment_terms_days", "must be 0 to 365")
	}
	if in.LeadTimeDays != nil && *in.LeadTimeDays < 0 {
		v.Add("lead_time_days", "must not be negative")
	}
	return v.Result()
}

func (h *Handler) createSupplier(w http.ResponseWriter, r *http.Request) {
	var in SupplierInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if f := in.check(true); f != nil {
		httpx.Fail(w, r, httpx.Invalid(f))
		return
	}
	web.Tx(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Supplier, error) {
		terms := 30
		if in.PaymentTermsDays != nil {
			terms = *in.PaymentTermsDays
		}
		var id uuid.UUID
		err := tx.QueryRow(ctx, `INSERT INTO suppliers (business_id, name, email, phone, vat_number, category, address, payment_terms_days, lead_time_days, notes)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`, p.BusinessID, strings.TrimSpace(*in.Name), in.Email, in.Phone, in.VATNumber,
			in.Category, in.Address, terms, in.LeadTimeDays, in.Notes).Scan(&id)
		if err != nil {
			return Supplier{}, err
		}
		s, err := database.One[Supplier](tx.Query(ctx, supplierSelect+` WHERE s.id = $2 GROUP BY s.id`, web.Today(), id))
		if err != nil {
			return s, err
		}
		return s, audit.Record(ctx, tx, "supplier.create", "supplier", id.String(), nil, s)
	})
}

func (h *Handler) updateSupplier(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var in SupplierInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if f := in.check(false); f != nil {
		httpx.Fail(w, r, httpx.Invalid(f))
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Supplier, error) {
		before, err := database.One[Supplier](tx.Query(ctx, supplierSelect+` WHERE s.id = $2 GROUP BY s.id`, web.Today(), id))
		if database.NotFound(err) {
			return before, httpx.NotFound("supplier")
		}
		if err != nil {
			return before, err
		}
		_, err = tx.Exec(ctx, `UPDATE suppliers SET name = coalesce($2, name), email = coalesce($3, email), phone = coalesce($4, phone),
			vat_number = coalesce($5, vat_number), category = coalesce($6, category), address = coalesce($7, address),
			payment_terms_days = coalesce($8, payment_terms_days), lead_time_days = coalesce($9, lead_time_days),
			notes = coalesce($10, notes), is_active = coalesce($11, is_active) WHERE id = $1`,
			id, in.Name, in.Email, in.Phone, in.VATNumber, in.Category, in.Address, in.PaymentTermsDays, in.LeadTimeDays, in.Notes, in.IsActive)
		if err != nil {
			return before, err
		}
		after, err := database.One[Supplier](tx.Query(ctx, supplierSelect+` WHERE s.id = $2 GROUP BY s.id`, web.Today(), id))
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "supplier.update", "supplier", id.String(), before, after)
	})
}
