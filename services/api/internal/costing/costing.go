// Package costing owns the operational dimensions the ledger is tagged with (cost centres,
// projects, jobs), products and services, recurring commitments and the fixed-asset register
// with straight-line depreciation.
package costing

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/numbering"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct {
	db     *database.DB
	ledger *ledger.Service
}

func NewHandler(db *database.DB, l *ledger.Service) *Handler { return &Handler{db: db, ledger: l} }

func (h *Handler) Routes(r chi.Router) {
	view, manage := authz.Require(authz.OperationsView), authz.Require(authz.OperationsManage)
	anyView := anyOf(authz.OperationsView, authz.SalesView, authz.PurchasesView, authz.ProcurementView)
	r.With(anyView).Get("/products", h.listProducts)
	r.With(manage).Post("/products", h.createProduct)
	r.With(manage).Patch("/products/{id}", h.updateProduct)
	r.With(anyView).Get("/cost-centres", h.listCostCentres)
	r.With(manage).Post("/cost-centres", h.createCostCentre)
	r.With(anyView).Get("/projects", h.listProjects)
	r.With(manage).Post("/projects", h.createProject)
	r.With(manage).Patch("/projects/{id}", h.updateProject)
	r.With(anyView).Get("/jobs", h.listJobs)
	r.With(manage).Post("/jobs", h.createJob)
	r.With(manage).Patch("/jobs/{id}", h.updateJob)
	r.With(anyOf(authz.OperationsView, authz.ForecastsView)).Get("/recurring-commitments", h.listRecurring)
	r.With(anyOf(authz.OperationsManage, authz.ForecastsManage)).Post("/recurring-commitments", h.createRecurring)
	r.With(anyOf(authz.OperationsManage, authz.ForecastsManage)).Patch("/recurring-commitments/{id}", h.updateRecurring)
	r.With(view).Get("/assets", h.listAssets)
	r.With(manage).Post("/assets", h.createAsset)
	r.With(authz.Require(authz.JournalsPost)).Post("/assets/depreciation", h.runDepreciation)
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

func trim(s *string) *string {
	if s == nil {
		return nil
	}
	t := strings.TrimSpace(*s)
	if t == "" {
		return nil
	}
	return &t
}

// ---- products --------------------------------------------------------------------------------

type Product struct {
	ID               uuid.UUID  `json:"id" db:"id"`
	SKU              *string    `json:"sku" db:"sku"`
	Name             string     `json:"name" db:"name"`
	Kind             string     `json:"kind" db:"kind"`
	Unit             string     `json:"unit" db:"unit"`
	SalePriceCents   *int64     `json:"sale_price_cents" db:"sale_price_cents"`
	CostPriceCents   *int64     `json:"cost_price_cents" db:"cost_price_cents"`
	IncomeAccountID  *uuid.UUID `json:"income_account_id" db:"income_account_id"`
	ExpenseAccountID *uuid.UUID `json:"expense_account_id" db:"expense_account_id"`
	TaxRateID        *uuid.UUID `json:"tax_rate_id" db:"tax_rate_id"`
	IsActive         bool       `json:"is_active" db:"is_active"`
	MarginBP         *int64     `json:"margin_bp" db:"-"`
}

func (p *Product) fill() {
	if p.SalePriceCents != nil && p.CostPriceCents != nil && *p.SalePriceCents > 0 {
		m, _ := money.Ratio(*p.SalePriceCents-*p.CostPriceCents, *p.SalePriceCents)
		p.MarginBP = &m
	}
}

const productCols = `id, sku, name, kind, unit, sale_price_cents, cost_price_cents, income_account_id, expense_account_id, tax_rate_id, is_active`

func (h *Handler) listProducts(w http.ResponseWriter, r *http.Request) {
	q, kind := web.QString(r, "q"), web.QString(r, "kind")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Product], error) {
		rows, err := database.Collect[Product](tx.Query(ctx, `SELECT `+productCols+` FROM products
			WHERE is_active AND ($1 = '' OR name ILIKE '%' || $1 || '%' OR sku ILIKE '%' || $1 || '%') AND ($2 = '' OR kind = $2) ORDER BY name`, q, kind))
		for i := range rows {
			rows[i].fill()
		}
		return httpx.List[Product]{Data: rows}, err
	})
}

type ProductInput struct {
	SKU              *string    `json:"sku"`
	Name             *string    `json:"name"`
	Kind             *string    `json:"kind"`
	Unit             *string    `json:"unit"`
	SalePriceCents   *int64     `json:"sale_price_cents"`
	CostPriceCents   *int64     `json:"cost_price_cents"`
	IncomeAccountID  *uuid.UUID `json:"income_account_id"`
	ExpenseAccountID *uuid.UUID `json:"expense_account_id"`
	TaxRateID        *uuid.UUID `json:"tax_rate_id"`
	IsActive         *bool      `json:"is_active"`
}

func (in ProductInput) check(create bool) map[string]string {
	v := validate.V{}
	if create {
		if in.Name == nil || strings.TrimSpace(*in.Name) == "" {
			v.Add("name", "is required")
		}
		if in.Kind == nil {
			v.Add("kind", "is required")
		}
	}
	if in.Kind != nil {
		v.OneOf("kind", *in.Kind, "product", "service")
	}
	if in.SalePriceCents != nil {
		v.NonNegative("sale_price_cents", *in.SalePriceCents)
	}
	if in.CostPriceCents != nil {
		v.NonNegative("cost_price_cents", *in.CostPriceCents)
	}
	return v.Result()
}

func (h *Handler) checkAccounts(ctx context.Context, tx pgx.Tx, income, expense *uuid.UUID) error {
	if income != nil {
		a, err := h.ledger.AccountInfo(ctx, tx, *income)
		if err != nil {
			return err
		}
		if a.Type != "revenue" {
			return httpx.Invalid(map[string]string{"income_account_id": "must be a revenue account"})
		}
	}
	if expense != nil {
		a, err := h.ledger.AccountInfo(ctx, tx, *expense)
		if err != nil {
			return err
		}
		if a.Type != "expense" && a.Subtype != "inventory" && a.Subtype != "fixed_asset" {
			return httpx.Invalid(map[string]string{"expense_account_id": "must be an expense, inventory or fixed-asset account"})
		}
	}
	return nil
}

func (h *Handler) createProduct(w http.ResponseWriter, r *http.Request) {
	var in ProductInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if f := in.check(true); f != nil {
		httpx.Fail(w, r, httpx.Invalid(f))
		return
	}
	web.Tx(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Product, error) {
		if err := h.checkAccounts(ctx, tx, in.IncomeAccountID, in.ExpenseAccountID); err != nil {
			return Product{}, err
		}
		unit := "each"
		if in.Unit != nil && *in.Unit != "" {
			unit = *in.Unit
		}
		pr, err := database.One[Product](tx.Query(ctx, `INSERT INTO products (business_id, sku, name, kind, unit, sale_price_cents, cost_price_cents,
			income_account_id, expense_account_id, tax_rate_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING `+productCols,
			p.BusinessID, trim(in.SKU), strings.TrimSpace(*in.Name), *in.Kind, unit, in.SalePriceCents, in.CostPriceCents,
			in.IncomeAccountID, in.ExpenseAccountID, in.TaxRateID))
		if database.IsUnique(err, "") {
			return pr, httpx.Conflict("duplicate_sku", "SKU %s is already used", *in.SKU)
		}
		if err != nil {
			return pr, err
		}
		pr.fill()
		return pr, audit.Record(ctx, tx, "product.create", "product", pr.ID.String(), nil, pr)
	})
}

func (h *Handler) updateProduct(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var in ProductInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if f := in.check(false); f != nil {
		httpx.Fail(w, r, httpx.Invalid(f))
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Product, error) {
		if err := h.checkAccounts(ctx, tx, in.IncomeAccountID, in.ExpenseAccountID); err != nil {
			return Product{}, err
		}
		pr, err := database.One[Product](tx.Query(ctx, `UPDATE products SET sku = coalesce($2, sku), name = coalesce($3, name), kind = coalesce($4, kind),
			unit = coalesce($5, unit), sale_price_cents = coalesce($6, sale_price_cents), cost_price_cents = coalesce($7, cost_price_cents),
			income_account_id = coalesce($8, income_account_id), expense_account_id = coalesce($9, expense_account_id),
			tax_rate_id = coalesce($10, tax_rate_id), is_active = coalesce($11, is_active) WHERE id = $1 RETURNING `+productCols,
			id, trim(in.SKU), in.Name, in.Kind, in.Unit, in.SalePriceCents, in.CostPriceCents, in.IncomeAccountID, in.ExpenseAccountID, in.TaxRateID, in.IsActive))
		if database.NotFound(err) {
			return pr, httpx.NotFound("product")
		}
		if err != nil {
			return pr, err
		}
		pr.fill()
		return pr, audit.Record(ctx, tx, "product.update", "product", id.String(), in, pr)
	})
}

// ---- cost centres ----------------------------------------------------------------------------

type CostCentre struct {
	ID       uuid.UUID `json:"id" db:"id"`
	Code     string    `json:"code" db:"code"`
	Name     string    `json:"name" db:"name"`
	Kind     string    `json:"kind" db:"kind"`
	IsActive bool      `json:"is_active" db:"is_active"`
}

func (h *Handler) listCostCentres(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[CostCentre], error) {
		rows, err := database.Collect[CostCentre](tx.Query(ctx, `SELECT id, code, name, kind, is_active FROM cost_centres ORDER BY kind, code`))
		return httpx.List[CostCentre]{Data: rows}, err
	})
}

type CostCentreInput struct {
	Code string `json:"code"`
	Name string `json:"name"`
	Kind string `json:"kind"` // free text: vehicle, route, site, branch, contract...
}

func (in *CostCentreInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("code", in.Code)
	v.Required("name", in.Name)
	if in.Kind == "" {
		in.Kind = "cost_centre"
	}
	v.MaxLen("kind", in.Kind, 40)
	return v.Result()
}

func (h *Handler) createCostCentre(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in CostCentreInput) (CostCentre, error) {
		cc, err := database.One[CostCentre](tx.Query(ctx, `INSERT INTO cost_centres (business_id, code, name, kind) VALUES ($1,$2,$3,$4)
			RETURNING id, code, name, kind, is_active`, p.BusinessID, strings.TrimSpace(in.Code), strings.TrimSpace(in.Name), strings.ToLower(strings.TrimSpace(in.Kind))))
		if err != nil {
			return cc, err
		}
		return cc, audit.Record(ctx, tx, "cost_centre.create", "cost_centre", cc.ID.String(), nil, cc)
	})
}

// ---- projects and jobs -----------------------------------------------------------------------

type Project struct {
	ID                 uuid.UUID  `json:"id" db:"id"`
	Code               string     `json:"code" db:"code"`
	Name               string     `json:"name" db:"name"`
	CustomerID         *uuid.UUID `json:"customer_id" db:"customer_id"`
	CustomerName       *string    `json:"customer_name" db:"customer_name"`
	Status             string     `json:"status" db:"status"`
	BudgetRevenueCents *int64     `json:"budget_revenue_cents" db:"budget_revenue_cents"`
	BudgetCostCents    *int64     `json:"budget_cost_cents" db:"budget_cost_cents"`
	StartDate          *web.Date  `json:"start_date" db:"start_date"`
	EndDate            *web.Date  `json:"end_date" db:"end_date"`
	RevenueCents       int64      `json:"revenue_cents" db:"revenue_cents"`
	CostCents          int64      `json:"cost_cents" db:"cost_cents"`
}

const projectSelect = `
	SELECT p.id, p.code, p.name, p.customer_id, c.name AS customer_name, p.status, p.budget_revenue_cents, p.budget_cost_cents,
	       p.start_date, p.end_date,
	       coalesce((SELECT sum(l.credit_cents - l.debit_cents) FROM journal_lines l JOIN accounts a ON a.id = l.account_id
	                 WHERE l.project_id = p.id AND a.type = 'revenue'), 0) AS revenue_cents,
	       coalesce((SELECT sum(l.debit_cents - l.credit_cents) FROM journal_lines l JOIN accounts a ON a.id = l.account_id
	                 WHERE l.project_id = p.id AND a.type = 'expense'), 0) AS cost_cents
	FROM projects p LEFT JOIN customers c ON c.id = p.customer_id`

func (h *Handler) listProjects(w http.ResponseWriter, r *http.Request) {
	status := web.QString(r, "status")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Project], error) {
		rows, err := database.Collect[Project](tx.Query(ctx, projectSelect+` WHERE ($1 = '' OR p.status = $1) ORDER BY p.code`, status))
		return httpx.List[Project]{Data: rows}, err
	})
}

type ProjectInput struct {
	Code               *string    `json:"code"`
	Name               *string    `json:"name"`
	CustomerID         *uuid.UUID `json:"customer_id"`
	Status             *string    `json:"status"`
	BudgetRevenueCents *int64     `json:"budget_revenue_cents"`
	BudgetCostCents    *int64     `json:"budget_cost_cents"`
	StartDate          *web.Date  `json:"start_date"`
	EndDate            *web.Date  `json:"end_date"`
}

func (h *Handler) createProject(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ProjectInput) (Project, error) {
		if in.Name == nil || strings.TrimSpace(*in.Name) == "" {
			return Project{}, httpx.Invalid(map[string]string{"name": "is required"})
		}
		if in.Code == nil || strings.TrimSpace(*in.Code) == "" {
			code, _, err := numbering.Next(ctx, tx, p.BusinessID, "PRJ")
			if err != nil {
				return Project{}, err
			}
			in.Code = &code
		}
		var id uuid.UUID
		err := tx.QueryRow(ctx, `INSERT INTO projects (business_id, code, name, customer_id, budget_revenue_cents, budget_cost_cents, start_date, end_date)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, p.BusinessID, strings.TrimSpace(*in.Code), strings.TrimSpace(*in.Name), in.CustomerID,
			in.BudgetRevenueCents, in.BudgetCostCents, in.StartDate, in.EndDate).Scan(&id)
		if err != nil {
			return Project{}, err
		}
		pr, err := database.One[Project](tx.Query(ctx, projectSelect+` WHERE p.id = $1`, id))
		if err != nil {
			return pr, err
		}
		return pr, audit.Record(ctx, tx, "project.create", "project", id.String(), nil, pr)
	})
}

func (h *Handler) updateProject(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ProjectInput) (Project, error) {
		if in.Status != nil {
			v := validate.V{}
			v.OneOf("status", *in.Status, "planned", "active", "on_hold", "completed", "cancelled")
			if f := v.Result(); f != nil {
				return Project{}, httpx.Invalid(f)
			}
		}
		tag, err := tx.Exec(ctx, `UPDATE projects SET code = coalesce($2, code), name = coalesce($3, name), customer_id = coalesce($4, customer_id),
			status = coalesce($5, status), budget_revenue_cents = coalesce($6, budget_revenue_cents), budget_cost_cents = coalesce($7, budget_cost_cents),
			start_date = coalesce($8, start_date), end_date = coalesce($9, end_date) WHERE id = $1`,
			id, in.Code, in.Name, in.CustomerID, in.Status, in.BudgetRevenueCents, in.BudgetCostCents, in.StartDate, in.EndDate)
		if err == nil && tag.RowsAffected() == 0 {
			return Project{}, httpx.NotFound("project")
		}
		if err != nil {
			return Project{}, err
		}
		pr, err := database.One[Project](tx.Query(ctx, projectSelect+` WHERE p.id = $1`, id))
		if err != nil {
			return pr, err
		}
		return pr, audit.Record(ctx, tx, "project.update", "project", id.String(), in, pr)
	})
}

type Job struct {
	ID           uuid.UUID  `json:"id" db:"id"`
	Code         string     `json:"code" db:"code"`
	Name         string     `json:"name" db:"name"`
	ProjectID    *uuid.UUID `json:"project_id" db:"project_id"`
	CustomerID   *uuid.UUID `json:"customer_id" db:"customer_id"`
	CustomerName *string    `json:"customer_name" db:"customer_name"`
	Status       string     `json:"status" db:"status"`
	QuotedCents  *int64     `json:"quoted_cents" db:"quoted_cents"`
	RevenueCents int64      `json:"revenue_cents" db:"revenue_cents"`
	CostCents    int64      `json:"cost_cents" db:"cost_cents"`
}

const jobSelect = `
	SELECT j.id, j.code, j.name, j.project_id, j.customer_id, c.name AS customer_name, j.status, j.quoted_cents,
	       coalesce((SELECT sum(l.credit_cents - l.debit_cents) FROM journal_lines l JOIN accounts a ON a.id = l.account_id
	                 WHERE l.job_id = j.id AND a.type = 'revenue'), 0) AS revenue_cents,
	       coalesce((SELECT sum(l.debit_cents - l.credit_cents) FROM journal_lines l JOIN accounts a ON a.id = l.account_id
	                 WHERE l.job_id = j.id AND a.type = 'expense'), 0) AS cost_cents
	FROM jobs j LEFT JOIN customers c ON c.id = j.customer_id`

func (h *Handler) listJobs(w http.ResponseWriter, r *http.Request) {
	status := web.QString(r, "status")
	project, err := web.QUUID(r, "project_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Job], error) {
		rows, err := database.Collect[Job](tx.Query(ctx, jobSelect+` WHERE ($1 = '' OR j.status = $1) AND ($2::uuid IS NULL OR j.project_id = $2) ORDER BY j.code`, status, project))
		return httpx.List[Job]{Data: rows}, err
	})
}

type JobInput struct {
	Code        *string    `json:"code"`
	Name        *string    `json:"name"`
	ProjectID   *uuid.UUID `json:"project_id"`
	CustomerID  *uuid.UUID `json:"customer_id"`
	Status      *string    `json:"status"`
	QuotedCents *int64     `json:"quoted_cents"`
}

func (h *Handler) createJob(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in JobInput) (Job, error) {
		if in.Name == nil || strings.TrimSpace(*in.Name) == "" {
			return Job{}, httpx.Invalid(map[string]string{"name": "is required"})
		}
		code := ""
		if in.Code != nil {
			code = strings.TrimSpace(*in.Code)
		}
		if code == "" {
			var err error
			if code, _, err = numbering.Next(ctx, tx, p.BusinessID, "JOB"); err != nil {
				return Job{}, err
			}
		}
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO jobs (business_id, code, name, project_id, customer_id, quoted_cents) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
			p.BusinessID, code, strings.TrimSpace(*in.Name), in.ProjectID, in.CustomerID, in.QuotedCents).Scan(&id); err != nil {
			return Job{}, err
		}
		j, err := database.One[Job](tx.Query(ctx, jobSelect+` WHERE j.id = $1`, id))
		if err != nil {
			return j, err
		}
		return j, audit.Record(ctx, tx, "job.create", "job", id.String(), nil, j)
	})
}

func (h *Handler) updateJob(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in JobInput) (Job, error) {
		if in.Status != nil {
			v := validate.V{}
			v.OneOf("status", *in.Status, "open", "completed", "cancelled")
			if f := v.Result(); f != nil {
				return Job{}, httpx.Invalid(f)
			}
		}
		tag, err := tx.Exec(ctx, `UPDATE jobs SET code = coalesce($2, code), name = coalesce($3, name), project_id = coalesce($4, project_id),
			customer_id = coalesce($5, customer_id), status = coalesce($6, status), quoted_cents = coalesce($7, quoted_cents) WHERE id = $1`,
			id, in.Code, in.Name, in.ProjectID, in.CustomerID, in.Status, in.QuotedCents)
		if err == nil && tag.RowsAffected() == 0 {
			return Job{}, httpx.NotFound("job")
		}
		if err != nil {
			return Job{}, err
		}
		j, err := database.One[Job](tx.Query(ctx, jobSelect+` WHERE j.id = $1`, id))
		if err != nil {
			return j, err
		}
		return j, audit.Record(ctx, tx, "job.update", "job", id.String(), in, j)
	})
}

// ---- recurring commitments -------------------------------------------------------------------

type Recurring struct {
	ID           uuid.UUID  `json:"id" db:"id"`
	Name         string     `json:"name" db:"name"`
	Direction    string     `json:"direction" db:"direction"`
	AmountCents  int64      `json:"amount_cents" db:"amount_cents"`
	Frequency    string     `json:"frequency" db:"frequency"`
	NextDate     web.Date   `json:"next_date" db:"next_date"`
	EndDate      *web.Date  `json:"end_date" db:"end_date"`
	AccountID    *uuid.UUID `json:"account_id" db:"account_id"`
	SupplierID   *uuid.UUID `json:"supplier_id" db:"supplier_id"`
	CustomerID   *uuid.UUID `json:"customer_id" db:"customer_id"`
	IsActive     bool       `json:"is_active" db:"is_active"`
	MonthlyCents int64      `json:"monthly_equivalent_cents" db:"-"`
}

// MonthlyEquivalent converts an amount at a frequency to a monthly figure.
func MonthlyEquivalent(amount int64, frequency string) int64 {
	switch frequency {
	case "weekly":
		return money.MulDiv(amount, 52, 12)
	case "quarterly":
		return money.MulDiv(amount, 1, 3)
	case "annually":
		return money.MulDiv(amount, 1, 12)
	}
	return amount
}

const recurringCols = `id, name, direction, amount_cents, frequency, next_date, end_date, account_id, supplier_id, customer_id, is_active`

func (h *Handler) listRecurring(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Recurring], error) {
		rows, err := database.Collect[Recurring](tx.Query(ctx, `SELECT `+recurringCols+` FROM recurring_commitments ORDER BY is_active DESC, direction, amount_cents DESC`))
		for i := range rows {
			rows[i].MonthlyCents = MonthlyEquivalent(rows[i].AmountCents, rows[i].Frequency)
		}
		return httpx.List[Recurring]{Data: rows}, err
	})
}

type RecurringInput struct {
	Name        *string    `json:"name"`
	Direction   *string    `json:"direction"`
	AmountCents *int64     `json:"amount_cents"`
	Frequency   *string    `json:"frequency"`
	NextDate    *web.Date  `json:"next_date"`
	EndDate     *web.Date  `json:"end_date"`
	AccountID   *uuid.UUID `json:"account_id"`
	SupplierID  *uuid.UUID `json:"supplier_id"`
	CustomerID  *uuid.UUID `json:"customer_id"`
	IsActive    *bool      `json:"is_active"`
}

func (in RecurringInput) check(create bool) map[string]string {
	v := validate.V{}
	if create {
		if in.Name == nil || *in.Name == "" {
			v.Add("name", "is required")
		}
		if in.Direction == nil {
			v.Add("direction", "is required")
		}
		if in.AmountCents == nil {
			v.Add("amount_cents", "is required")
		}
		if in.Frequency == nil {
			v.Add("frequency", "is required")
		}
		if in.NextDate == nil || in.NextDate.IsZero() {
			v.Add("next_date", "is required")
		}
	}
	if in.Direction != nil {
		v.OneOf("direction", *in.Direction, "inflow", "outflow")
	}
	if in.Frequency != nil {
		v.OneOf("frequency", *in.Frequency, "weekly", "monthly", "quarterly", "annually")
	}
	if in.AmountCents != nil {
		v.Positive("amount_cents", *in.AmountCents)
	}
	return v.Result()
}

func (h *Handler) createRecurring(w http.ResponseWriter, r *http.Request) {
	var in RecurringInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if f := in.check(true); f != nil {
		httpx.Fail(w, r, httpx.Invalid(f))
		return
	}
	web.Tx(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Recurring, error) {
		rc, err := database.One[Recurring](tx.Query(ctx, `INSERT INTO recurring_commitments (business_id, name, direction, amount_cents, frequency, next_date, end_date, account_id, supplier_id, customer_id)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING `+recurringCols,
			p.BusinessID, strings.TrimSpace(*in.Name), *in.Direction, *in.AmountCents, *in.Frequency, in.NextDate, in.EndDate, in.AccountID, in.SupplierID, in.CustomerID))
		if err != nil {
			return rc, err
		}
		rc.MonthlyCents = MonthlyEquivalent(rc.AmountCents, rc.Frequency)
		return rc, audit.Record(ctx, tx, "recurring.create", "recurring_commitment", rc.ID.String(), nil, rc)
	})
}

func (h *Handler) updateRecurring(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var in RecurringInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if f := in.check(false); f != nil {
		httpx.Fail(w, r, httpx.Invalid(f))
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Recurring, error) {
		rc, err := database.One[Recurring](tx.Query(ctx, `UPDATE recurring_commitments SET name = coalesce($2, name), direction = coalesce($3, direction),
			amount_cents = coalesce($4, amount_cents), frequency = coalesce($5, frequency), next_date = coalesce($6, next_date),
			end_date = coalesce($7, end_date), account_id = coalesce($8, account_id), supplier_id = coalesce($9, supplier_id),
			customer_id = coalesce($10, customer_id), is_active = coalesce($11, is_active) WHERE id = $1 RETURNING `+recurringCols,
			id, in.Name, in.Direction, in.AmountCents, in.Frequency, in.NextDate, in.EndDate, in.AccountID, in.SupplierID, in.CustomerID, in.IsActive))
		if database.NotFound(err) {
			return rc, httpx.NotFound("recurring commitment")
		}
		if err != nil {
			return rc, err
		}
		rc.MonthlyCents = MonthlyEquivalent(rc.AmountCents, rc.Frequency)
		return rc, audit.Record(ctx, tx, "recurring.update", "recurring_commitment", id.String(), in, rc)
	})
}

// ---- assets and depreciation -----------------------------------------------------------------

type Asset struct {
	ID                   uuid.UUID  `json:"id" db:"id"`
	Name                 string     `json:"name" db:"name"`
	Category             string     `json:"category" db:"category"`
	AcquisitionDate      web.Date   `json:"acquisition_date" db:"acquisition_date"`
	CostCents            int64      `json:"cost_cents" db:"cost_cents"`
	ResidualCents        int64      `json:"residual_cents" db:"residual_cents"`
	UsefulLifeMonths     int        `json:"useful_life_months" db:"useful_life_months"`
	AssetAccountID       uuid.UUID  `json:"asset_account_id" db:"asset_account_id"`
	AccumulatedAccountID uuid.UUID  `json:"accumulated_depreciation_account_id" db:"accumulated_depreciation_account_id"`
	ExpenseAccountID     uuid.UUID  `json:"depreciation_expense_account_id" db:"depreciation_expense_account_id"`
	CostCentreID         *uuid.UUID `json:"cost_centre_id" db:"cost_centre_id"`
	Status               string     `json:"status" db:"status"`
	AccumulatedCents     int64      `json:"accumulated_depreciation_cents" db:"accumulated_cents"`
	CarryingCents        int64      `json:"carrying_value_cents" db:"-"`
	MonthlyCents         int64      `json:"monthly_depreciation_cents" db:"-"`
}

const assetSelect = `
	SELECT a.id, a.name, a.category, a.acquisition_date, a.cost_cents, a.residual_cents, a.useful_life_months, a.asset_account_id,
	       a.accumulated_depreciation_account_id, a.depreciation_expense_account_id, a.cost_centre_id, a.status,
	       coalesce((SELECT sum(amount_cents) FROM depreciation_records d WHERE d.asset_id = a.id), 0) AS accumulated_cents
	FROM assets a`

// MonthlyDepreciation is straight-line: (cost - residual) / life, rounded to the cent. The
// final month takes whatever remains so the total is exact.
func MonthlyDepreciation(cost, residual int64, lifeMonths int) int64 {
	return money.MulDiv(cost-residual, 1, int64(lifeMonths))
}

func (a *Asset) fill() {
	a.CarryingCents = a.CostCents - a.AccumulatedCents
	a.MonthlyCents = MonthlyDepreciation(a.CostCents, a.ResidualCents, a.UsefulLifeMonths)
}

func (h *Handler) listAssets(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Asset], error) {
		rows, err := database.Collect[Asset](tx.Query(ctx, assetSelect+` ORDER BY a.status, a.acquisition_date DESC`))
		for i := range rows {
			rows[i].fill()
		}
		return httpx.List[Asset]{Data: rows}, err
	})
}

type AssetInput struct {
	Name                 string     `json:"name"`
	Category             string     `json:"category"`
	AcquisitionDate      web.Date   `json:"acquisition_date"`
	CostCents            int64      `json:"cost_cents"`
	ResidualCents        int64      `json:"residual_cents"`
	UsefulLifeMonths     int        `json:"useful_life_months"`
	AssetAccountID       uuid.UUID  `json:"asset_account_id"`
	AccumulatedAccountID uuid.UUID  `json:"accumulated_depreciation_account_id"`
	ExpenseAccountID     *uuid.UUID `json:"depreciation_expense_account_id"`
	CostCentreID         *uuid.UUID `json:"cost_centre_id"`
}

func (in AssetInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("name", in.Name)
	v.Required("category", in.Category)
	if in.AcquisitionDate.IsZero() {
		v.Add("acquisition_date", "is required")
	}
	v.Positive("cost_cents", in.CostCents)
	v.NonNegative("residual_cents", in.ResidualCents)
	if in.ResidualCents >= in.CostCents {
		v.Add("residual_cents", "must be less than cost")
	}
	if in.UsefulLifeMonths < 1 || in.UsefulLifeMonths > 600 {
		v.Add("useful_life_months", "must be 1 to 600")
	}
	return v.Result()
}

// createAsset registers an asset. Its cost reaches the ledger through the bill or payment that
// bought it (coded to the asset account); the register drives depreciation.
func (h *Handler) createAsset(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in AssetInput) (Asset, error) {
		aa, err := h.ledger.AccountInfo(ctx, tx, in.AssetAccountID)
		if err != nil {
			return Asset{}, err
		}
		ad, err := h.ledger.AccountInfo(ctx, tx, in.AccumulatedAccountID)
		if err != nil {
			return Asset{}, err
		}
		if aa.Subtype != "fixed_asset" || ad.Subtype != "accumulated_depreciation" {
			return Asset{}, httpx.Invalid(map[string]string{"asset_account_id": "use a fixed-asset account and its accumulated-depreciation account"})
		}
		exp := in.ExpenseAccountID
		if exp == nil {
			id, err := h.ledger.SystemAccount(ctx, tx, ledger.KeyDepreciation)
			if err != nil {
				return Asset{}, err
			}
			exp = &id
		}
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO assets (business_id, name, category, acquisition_date, cost_cents, residual_cents, useful_life_months,
			asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id, cost_centre_id)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`, p.BusinessID, in.Name, in.Category, in.AcquisitionDate, in.CostCents,
			in.ResidualCents, in.UsefulLifeMonths, in.AssetAccountID, in.AccumulatedAccountID, exp, in.CostCentreID).Scan(&id); err != nil {
			return Asset{}, err
		}
		a, err := database.One[Asset](tx.Query(ctx, assetSelect+` WHERE a.id = $1`, id))
		if err != nil {
			return a, err
		}
		a.fill()
		return a, audit.Record(ctx, tx, "asset.create", "asset", id.String(), nil, a)
	})
}

type DepreciationRun struct {
	PeriodEnd  web.Date      `json:"period_end"`
	EntryID    *uuid.UUID    `json:"journal_entry_id"`
	TotalCents int64         `json:"total_cents"`
	Assets     []AssetCharge `json:"assets"`
}

type AssetCharge struct {
	AssetID     uuid.UUID `json:"asset_id"`
	Name        string    `json:"name"`
	AmountCents int64     `json:"amount_cents"`
}

// runDepreciation charges one month for every active asset acquired before the month ended.
// It is idempotent: an asset already charged for the month is skipped.
func (h *Handler) runDepreciation(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in struct {
		Month string `json:"month"`
	}) (DepreciationRun, error) {
		m, err := time.Parse("2006-01", in.Month)
		if err != nil {
			return DepreciationRun{}, httpx.Invalid(map[string]string{"month": "must be YYYY-MM"})
		}
		end := time.Date(m.Year(), m.Month(), 1, 0, 0, 0, 0, time.UTC).AddDate(0, 1, -1)
		assets, err := database.Collect[Asset](tx.Query(ctx, assetSelect+`
			WHERE a.status = 'active' AND a.acquisition_date <= $1
			  AND NOT EXISTS (SELECT 1 FROM depreciation_records d WHERE d.asset_id = a.id AND d.period_end = $1)
			FOR UPDATE OF a`, end))
		if err != nil {
			return DepreciationRun{}, err
		}
		run := DepreciationRun{PeriodEnd: web.D(end), Assets: []AssetCharge{}}
		var lines []ledger.LineInput
		for _, a := range assets {
			remaining := a.CostCents - a.ResidualCents - a.AccumulatedCents
			if remaining <= 0 {
				continue
			}
			amt := MonthlyDepreciation(a.CostCents, a.ResidualCents, a.UsefulLifeMonths)
			if amt > remaining {
				amt = remaining
			}
			if amt <= 0 {
				continue
			}
			run.Assets = append(run.Assets, AssetCharge{AssetID: a.ID, Name: a.Name, AmountCents: amt})
			run.TotalCents += amt
			lines = append(lines,
				ledger.LineInput{AccountID: a.ExpenseAccountID, Debit: amt, Description: "Depreciation: " + a.Name, CostCentreID: a.CostCentreID},
				ledger.LineInput{AccountID: a.AccumulatedAccountID, Credit: amt, Description: "Depreciation: " + a.Name})
		}
		if len(lines) == 0 {
			return run, nil
		}
		e, err := h.ledger.Post(ctx, tx, ledger.EntryInput{Date: end,
			Description: "Depreciation for " + m.Format("January 2006"), SourceType: "depreciation", Lines: lines})
		if err != nil {
			return run, err
		}
		run.EntryID = &e.ID
		for _, c := range run.Assets {
			if _, err := tx.Exec(ctx, `INSERT INTO depreciation_records (business_id, asset_id, period_end, amount_cents, journal_entry_id) VALUES ($1,$2,$3,$4,$5)`,
				p.BusinessID, c.AssetID, end, c.AmountCents, e.ID); err != nil {
				return run, err
			}
		}
		return run, audit.Record(ctx, tx, "asset.depreciate", "journal_entry", e.ID.String(), nil, run)
	})
}
