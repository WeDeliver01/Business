// Package procurement covers the path from need to bill: supplier catalogues and landed-cost
// comparison, purchase requests, supplier quotes, purchase orders with threshold approval and
// segregation of duties, goods receipts, and bills raised from orders with a three-way match.
package procurement

import (
	"context"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/expenses"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct {
	db       *database.DB
	ledger   *ledger.Service
	expenses *expenses.Service
}

func NewHandler(db *database.DB, l *ledger.Service, e *expenses.Service) *Handler {
	return &Handler{db: db, ledger: l, expenses: e}
}

func (h *Handler) Routes(r chi.Router) {
	view := authz.Require(authz.ProcurementView)
	manage := authz.Require(authz.ProcurementManage)
	request := authz.Require(authz.ProcurementRequest)
	approve := authz.Require(authz.ProcurementApprove)

	r.With(view).Get("/supplier-products", h.listSupplierProducts)
	r.With(manage).Post("/supplier-products", h.createSupplierProduct)
	r.With(manage).Patch("/supplier-products/{id}", h.updateSupplierProduct)
	r.With(view).Get("/procurement/compare", h.compare)
	r.With(view).Get("/procurement/summary", h.summary)

	r.With(view).Get("/purchase-requests", h.listRequests)
	r.With(request).Post("/purchase-requests", h.createRequest)
	r.With(view).Get("/purchase-requests/{id}", h.getRequest)
	r.With(approve).Post("/purchase-requests/{id}/approve", h.decideRequest(true))
	r.With(approve).Post("/purchase-requests/{id}/reject", h.decideRequest(false))
	r.With(request).Post("/purchase-requests/{id}/cancel", h.cancelRequest)
	r.With(view).Get("/purchase-requests/{id}/quotes", h.compareQuotes)

	r.With(view).Get("/supplier-quotes", h.listQuotes)
	r.With(manage).Post("/supplier-quotes", h.createQuote)
	r.With(view).Get("/supplier-quotes/{id}", h.getQuote)
	r.With(manage).Post("/supplier-quotes/{id}/accept", h.acceptQuote)
	r.With(manage).Post("/supplier-quotes/{id}/reject", h.rejectQuote)

	r.With(view).Get("/purchase-orders", h.listOrders)
	r.With(manage).Post("/purchase-orders", h.createOrder)
	r.With(view).Get("/purchase-orders/{id}", h.getOrder)
	r.With(manage).Put("/purchase-orders/{id}", h.updateOrder)
	r.With(manage).Delete("/purchase-orders/{id}", h.deleteOrder)
	r.With(manage).Post("/purchase-orders/{id}/submit", h.submitOrder)
	r.With(approve).Post("/purchase-orders/{id}/approve", h.approveOrder)
	r.With(approve).Post("/purchase-orders/{id}/reject", h.rejectOrder)
	r.With(manage).Post("/purchase-orders/{id}/cancel", h.cancelOrder)
	r.With(manage).Post("/purchase-orders/{id}/close", h.closeOrder)
	r.With(manage).Post("/purchase-orders/{id}/receipts", h.receive)
	r.With(view).Get("/goods-receipts", h.listReceipts)
	r.With(authz.Require(authz.PurchasesManage)).Post("/purchase-orders/{id}/bill", h.billOrder)
}

// ---- supplier products -----------------------------------------------------------------------

type SupplierProduct struct {
	ID                uuid.UUID  `json:"id" db:"id"`
	SupplierID        uuid.UUID  `json:"supplier_id" db:"supplier_id"`
	SupplierName      string     `json:"supplier_name" db:"supplier_name"`
	ProductID         *uuid.UUID `json:"product_id" db:"product_id"`
	ProductName       *string    `json:"product_name" db:"product_name"`
	Name              string     `json:"name" db:"name"`
	SupplierSKU       *string    `json:"supplier_sku" db:"supplier_sku"`
	Unit              string     `json:"unit" db:"unit"`
	UnitPriceCents    int64      `json:"unit_price_cents" db:"unit_price_cents"`
	PriceIncludesVAT  bool       `json:"price_includes_vat" db:"price_includes_vat"`
	TaxRateID         uuid.UUID  `json:"tax_rate_id" db:"tax_rate_id"`
	MinOrderQty       money.Qty  `json:"min_order_qty" db:"min_order_qty"`
	DeliveryFeeCents  int64      `json:"delivery_fee_cents" db:"delivery_fee_cents"`
	FreeDeliveryOver  *int64     `json:"free_delivery_over_cents" db:"free_delivery_over_cents"`
	LeadTimeDays      *int       `json:"lead_time_days" db:"lead_time_days"`
	PaymentTermsDays  *int       `json:"payment_terms_days" db:"payment_terms_days"`
	InStock           bool       `json:"in_stock" db:"in_stock"`
	ValidUntil        *web.Date  `json:"valid_until" db:"valid_until"`
	IsActive          bool       `json:"is_active" db:"is_active"`
	LastPaidUnitCents *int64     `json:"last_paid_unit_cents" db:"last_paid_unit_cents"`
	UpdatedAt         time.Time  `json:"updated_at" db:"updated_at"`
}

const spSelect = `
	SELECT sp.id, sp.supplier_id, s.name AS supplier_name, sp.product_id, p.name AS product_name, sp.name, sp.supplier_sku, sp.unit,
	       sp.unit_price_cents, sp.price_includes_vat, sp.tax_rate_id, sp.min_order_qty, sp.delivery_fee_cents, sp.free_delivery_over_cents,
	       sp.lead_time_days, coalesce(sp.payment_terms_days, s.payment_terms_days) AS payment_terms_days, sp.in_stock, sp.valid_until,
	       sp.is_active, sp.updated_at,
	       (SELECT bl.unit_price_cents FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id
	        WHERE b.supplier_id = sp.supplier_id AND bl.product_id = sp.product_id AND b.status IN ('posted','partially_paid','paid')
	        ORDER BY b.bill_date DESC LIMIT 1) AS last_paid_unit_cents
	FROM supplier_products sp JOIN suppliers s ON s.id = sp.supplier_id LEFT JOIN products p ON p.id = sp.product_id`

func (h *Handler) listSupplierProducts(w http.ResponseWriter, r *http.Request) {
	supplier, err := web.QUUID(r, "supplier_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	product, err := web.QUUID(r, "product_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	q := web.QString(r, "q")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[SupplierProduct], error) {
		rows, err := database.Collect[SupplierProduct](tx.Query(ctx, spSelect+`
			WHERE ($1::uuid IS NULL OR sp.supplier_id = $1) AND ($2::uuid IS NULL OR sp.product_id = $2)
			  AND ($3 = '' OR sp.name ILIKE '%' || $3 || '%' OR sp.supplier_sku ILIKE '%' || $3 || '%')
			ORDER BY sp.is_active DESC, sp.name, s.name LIMIT 500`, supplier, product, q))
		return httpx.List[SupplierProduct]{Data: rows}, err
	})
}

type SupplierProductInput struct {
	SupplierID       *uuid.UUID `json:"supplier_id"`
	ProductID        *uuid.UUID `json:"product_id"`
	Name             *string    `json:"name"`
	SupplierSKU      *string    `json:"supplier_sku"`
	Unit             *string    `json:"unit"`
	UnitPriceCents   *int64     `json:"unit_price_cents"`
	PriceIncludesVAT *bool      `json:"price_includes_vat"`
	TaxRateID        *uuid.UUID `json:"tax_rate_id"`
	MinOrderQty      *money.Qty `json:"min_order_qty"`
	DeliveryFeeCents *int64     `json:"delivery_fee_cents"`
	FreeDeliveryOver *int64     `json:"free_delivery_over_cents"`
	LeadTimeDays     *int       `json:"lead_time_days"`
	PaymentTermsDays *int       `json:"payment_terms_days"`
	InStock          *bool      `json:"in_stock"`
	ValidUntil       *web.Date  `json:"valid_until"`
	IsActive         *bool      `json:"is_active"`
}

func (in SupplierProductInput) Validate() map[string]string {
	v := validate.V{}
	if in.UnitPriceCents != nil && *in.UnitPriceCents < 0 {
		v.Add("unit_price_cents", "must not be negative")
	}
	if in.MinOrderQty != nil && *in.MinOrderQty <= 0 {
		v.Add("min_order_qty", "must be greater than zero")
	}
	if in.DeliveryFeeCents != nil && *in.DeliveryFeeCents < 0 {
		v.Add("delivery_fee_cents", "must not be negative")
	}
	return v.Result()
}

func (h *Handler) defaultRate(ctx context.Context, tx pgx.Tx) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `SELECT CASE WHEN b.vat_registered THEN (SELECT id FROM tax_rates WHERE code = 'STD')
		ELSE (SELECT id FROM tax_rates WHERE code = 'NONE') END FROM businesses b WHERE b.id = app_business_id()`).Scan(&id)
	return id, err
}

func (h *Handler) createSupplierProduct(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in SupplierProductInput) (*SupplierProduct, error) {
		f := validate.V{}
		if in.SupplierID == nil {
			f.Add("supplier_id", "is required")
		}
		if in.Name == nil || strings.TrimSpace(*in.Name) == "" {
			f.Add("name", "is required")
		}
		if in.UnitPriceCents == nil {
			f.Add("unit_price_cents", "is required")
		}
		if res := f.Result(); res != nil {
			return nil, httpx.Invalid(res)
		}
		if in.TaxRateID == nil {
			id, err := h.defaultRate(ctx, tx)
			if err != nil {
				return nil, err
			}
			in.TaxRateID = &id
		}
		if _, err := h.ledger.TaxRateFor(ctx, tx, *in.TaxRateID); err != nil {
			return nil, err
		}
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO supplier_products (business_id, supplier_id, product_id, name, supplier_sku, unit, unit_price_cents,
			price_includes_vat, tax_rate_id, min_order_qty, delivery_fee_cents, free_delivery_over_cents, lead_time_days, payment_terms_days, in_stock, valid_until)
			VALUES ($1,$2,$3,$4,$5,coalesce($6,'each'),$7,coalesce($8,false),$9,coalesce($10,1),coalesce($11,0),$12,$13,$14,coalesce($15,true),$16) RETURNING id`,
			p.BusinessID, in.SupplierID, in.ProductID, strings.TrimSpace(*in.Name), in.SupplierSKU, in.Unit, in.UnitPriceCents, in.PriceIncludesVAT,
			in.TaxRateID, in.MinOrderQty, in.DeliveryFeeCents, in.FreeDeliveryOver, in.LeadTimeDays, in.PaymentTermsDays, in.InStock, in.ValidUntil).Scan(&id); err != nil {
			return nil, err
		}
		sp, err := database.One[SupplierProduct](tx.Query(ctx, spSelect+` WHERE sp.id = $1`, id))
		if err != nil {
			return nil, err
		}
		return &sp, audit.Record(ctx, tx, "supplier_product.create", "supplier_product", id.String(), nil, sp)
	})
}

func (h *Handler) updateSupplierProduct(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in SupplierProductInput) (*SupplierProduct, error) {
		before, err := database.One[SupplierProduct](tx.Query(ctx, spSelect+` WHERE sp.id = $1`, id))
		if database.NotFound(err) {
			return nil, httpx.NotFound("supplier product")
		}
		if err != nil {
			return nil, err
		}
		if in.TaxRateID != nil {
			if _, err := h.ledger.TaxRateFor(ctx, tx, *in.TaxRateID); err != nil {
				return nil, err
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE supplier_products SET product_id = coalesce($2, product_id), name = coalesce($3, name),
			supplier_sku = coalesce($4, supplier_sku), unit = coalesce($5, unit), unit_price_cents = coalesce($6, unit_price_cents),
			price_includes_vat = coalesce($7, price_includes_vat), tax_rate_id = coalesce($8, tax_rate_id), min_order_qty = coalesce($9, min_order_qty),
			delivery_fee_cents = coalesce($10, delivery_fee_cents), free_delivery_over_cents = coalesce($11, free_delivery_over_cents),
			lead_time_days = coalesce($12, lead_time_days), payment_terms_days = coalesce($13, payment_terms_days), in_stock = coalesce($14, in_stock),
			valid_until = coalesce($15, valid_until), is_active = coalesce($16, is_active), updated_at = now() WHERE id = $1`,
			id, in.ProductID, in.Name, in.SupplierSKU, in.Unit, in.UnitPriceCents, in.PriceIncludesVAT, in.TaxRateID, in.MinOrderQty,
			in.DeliveryFeeCents, in.FreeDeliveryOver, in.LeadTimeDays, in.PaymentTermsDays, in.InStock, in.ValidUntil, in.IsActive); err != nil {
			return nil, err
		}
		sp, err := database.One[SupplierProduct](tx.Query(ctx, spSelect+` WHERE sp.id = $1`, id))
		if err != nil {
			return nil, err
		}
		return &sp, audit.Record(ctx, tx, "supplier_product.update", "supplier_product", id.String(), before, sp)
	})
}

// ---- landed cost comparison ------------------------------------------------------------------

type Offer struct {
	SupplierProduct
	OrderQty       money.Qty `json:"order_qty"`
	GoodsExVAT     int64     `json:"goods_ex_vat_cents"`
	DeliveryExVAT  int64     `json:"delivery_ex_vat_cents"`
	VAT            int64     `json:"vat_cents"`
	TotalInclVAT   int64     `json:"total_incl_vat_cents"`
	LandedCost     int64     `json:"landed_cost_cents"`
	LandedUnitCost int64     `json:"landed_unit_cost_cents"`
	SavingVsWorst  int64     `json:"saving_vs_highest_cents"`
	PriceChangeBP  *int64    `json:"price_change_vs_last_paid_bp"`
	Rank           int       `json:"rank"`
	Warnings       []string  `json:"warnings"`
}

type Comparison struct {
	Quantity       money.Qty `json:"quantity"`
	VATRecoverable bool      `json:"vat_recoverable"`
	Basis          string    `json:"basis"`
	Offers         []Offer   `json:"offers"`
}

// Landed prices an order from a catalogue line: the quantity is raised to the minimum order,
// delivery is waived above the free-delivery level, and VAT is added at the line's rate. A
// VAT-registered business compares costs excluding VAT because it claims the VAT back.
func Landed(sp SupplierProduct, qty money.Qty, rateBP int64, vatRecoverable bool, asOf time.Time) Offer {
	o := Offer{SupplierProduct: sp, OrderQty: qty, Warnings: []string{}}
	if qty < sp.MinOrderQty {
		o.OrderQty = sp.MinOrderQty
		o.Warnings = append(o.Warnings, "raised to the minimum order of "+sp.MinOrderQty.String())
	}
	line := money.PriceLine(o.OrderQty, sp.UnitPriceCents, 0, rateBP, sp.PriceIncludesVAT)
	o.GoodsExVAT = line.Subtotal
	o.VAT = line.Tax
	if sp.FreeDeliveryOver == nil || line.Subtotal < *sp.FreeDeliveryOver {
		d := money.PriceLine(money.QtyFromInt(1), sp.DeliveryFeeCents, 0, rateBP, false)
		o.DeliveryExVAT = d.Subtotal
		o.VAT += d.Tax
	}
	o.TotalInclVAT = o.GoodsExVAT + o.DeliveryExVAT + o.VAT
	o.LandedCost = o.TotalInclVAT
	if vatRecoverable {
		o.LandedCost = o.GoodsExVAT + o.DeliveryExVAT
	}
	o.LandedUnitCost = money.MulDiv(o.LandedCost, money.QtyScale, int64(o.OrderQty))
	if !sp.InStock {
		o.Warnings = append(o.Warnings, "out of stock")
	}
	if sp.ValidUntil != nil && sp.ValidUntil.Before(asOf) {
		o.Warnings = append(o.Warnings, "price expired "+sp.ValidUntil.Format("2006-01-02"))
	}
	if sp.LastPaidUnitCents != nil && *sp.LastPaidUnitCents > 0 {
		unitEx := money.PriceLine(money.QtyFromInt(1), sp.UnitPriceCents, 0, rateBP, sp.PriceIncludesVAT).Subtotal
		if v, ok := money.Ratio(unitEx-*sp.LastPaidUnitCents, *sp.LastPaidUnitCents); ok {
			o.PriceChangeBP = &v
		}
	}
	return o
}

func (h *Handler) compare(w http.ResponseWriter, r *http.Request) {
	product, err := web.QUUID(r, "product_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	q := web.QString(r, "q")
	if product == nil && q == "" {
		httpx.Fail(w, r, httpx.Invalid(map[string]string{"product_id": "give a product or a search term"}))
		return
	}
	qty := money.QtyFromInt(1)
	if s := web.QString(r, "quantity"); s != "" {
		if qty, err = money.ParseQty(s); err != nil || qty <= 0 {
			httpx.Fail(w, r, httpx.Invalid(map[string]string{"quantity": "must be a positive number"}))
			return
		}
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Comparison, error) {
		rows, err := database.Collect[SupplierProduct](tx.Query(ctx, spSelect+`
			WHERE sp.is_active AND s.is_active AND ($1::uuid IS NULL OR sp.product_id = $1)
			  AND ($2 = '' OR sp.name ILIKE '%' || $2 || '%' OR p.name ILIKE '%' || $2 || '%')`, product, q))
		if err != nil {
			return nil, err
		}
		c := &Comparison{Quantity: qty, Offers: []Offer{}}
		if err := tx.QueryRow(ctx, `SELECT vat_registered FROM businesses WHERE id = app_business_id()`).Scan(&c.VATRecoverable); err != nil {
			return nil, err
		}
		c.Basis = "including VAT"
		if c.VATRecoverable {
			c.Basis = "excluding VAT, which you claim back"
		}
		today := web.Today()
		for _, sp := range rows {
			rate, err := h.ledger.TaxRate(ctx, tx, sp.TaxRateID)
			if err != nil {
				return nil, err
			}
			c.Offers = append(c.Offers, Landed(sp, qty, rate.RateBP, c.VATRecoverable, today))
		}
		// Usable offers first (in stock, current price), then by the landed cost of meeting the
		// need. Ranking by unit cost would favour a supplier whose minimum order forces a larger buy.
		usable := func(o Offer) bool { return o.InStock && (o.ValidUntil == nil || !o.ValidUntil.Before(today)) }
		sort.SliceStable(c.Offers, func(i, j int) bool {
			a, b := c.Offers[i], c.Offers[j]
			if usable(a) != usable(b) {
				return usable(a)
			}
			return a.LandedCost < b.LandedCost
		})
		var worst int64
		for _, o := range c.Offers {
			if o.LandedCost > worst {
				worst = o.LandedCost
			}
		}
		for i := range c.Offers {
			c.Offers[i].Rank = i + 1
			c.Offers[i].SavingVsWorst = worst - c.Offers[i].LandedCost
		}
		return c, nil
	})
}

// ---- summary ---------------------------------------------------------------------------------

type SpendRow struct {
	ID     *uuid.UUID `json:"id" db:"id"`
	Name   string     `json:"name" db:"name"`
	Amount int64      `json:"amount_cents" db:"amount"`
}

type Summary struct {
	OpenCommitments       int64      `json:"open_commitments_cents"`
	OpenOrders            int        `json:"open_orders"`
	AwaitingApproval      int        `json:"orders_awaiting_approval"`
	AwaitingApprovalCents int64      `json:"orders_awaiting_approval_cents"`
	RequestsAwaiting      int        `json:"requests_awaiting_decision"`
	UnmatchedBills        int        `json:"bills_with_match_variance"`
	SpendBySupplier       []SpendRow `json:"spend_by_supplier_12m"`
	SpendByCostCentre     []SpendRow `json:"spend_by_cost_centre_12m"`
	PriceIncreases        []Offer    `json:"price_increases"`
}

func (h *Handler) summary(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Summary, error) {
		s := &Summary{}
		today := web.Today()
		if err := tx.QueryRow(ctx, `SELECT
			coalesce(sum(round(po.total_cents * x.unbilled_share)), 0)::bigint, count(*) FILTER (WHERE x.unbilled_share > 0)
			FROM purchase_orders po JOIN LATERAL (
				SELECT coalesce(sum((l.quantity - least(l.quantity_billed, l.quantity)) * l.unit_price_cents) / nullif(sum(l.quantity * l.unit_price_cents), 0), 0) AS unbilled_share
				FROM purchase_order_lines l WHERE l.purchase_order_id = po.id) x ON true
			WHERE po.status IN ('approved','partially_received','received')`).Scan(&s.OpenCommitments, &s.OpenOrders); err != nil {
			return nil, err
		}
		if err := tx.QueryRow(ctx, `SELECT count(*), coalesce(sum(total_cents), 0) FROM purchase_orders WHERE status = 'pending_approval'`).
			Scan(&s.AwaitingApproval, &s.AwaitingApprovalCents); err != nil {
			return nil, err
		}
		if err := tx.QueryRow(ctx, `SELECT (SELECT count(*) FROM purchase_requests WHERE status = 'submitted'),
			(SELECT count(*) FROM bills WHERE match_status = 'variance' AND status <> 'void')`).Scan(&s.RequestsAwaiting, &s.UnmatchedBills); err != nil {
			return nil, err
		}
		var err error
		s.SpendBySupplier, err = database.Collect[SpendRow](tx.Query(ctx, `
			SELECT s.id, s.name, sum(b.subtotal_cents)::bigint AS amount FROM bills b JOIN suppliers s ON s.id = b.supplier_id
			WHERE b.status IN ('posted','partially_paid','paid') AND b.bill_date > $1::date - 365 GROUP BY s.id ORDER BY 3 DESC LIMIT 10`, today))
		if err != nil {
			return nil, err
		}
		s.SpendByCostCentre, err = database.Collect[SpendRow](tx.Query(ctx, `
			SELECT c.id, coalesce(c.name, 'No cost centre') AS name, sum(l.subtotal_cents)::bigint AS amount
			FROM bill_lines l JOIN bills b ON b.id = l.bill_id LEFT JOIN cost_centres c ON c.id = l.cost_centre_id
			WHERE b.status IN ('posted','partially_paid','paid') AND b.bill_date > $1::date - 365 GROUP BY c.id, c.name ORDER BY 3 DESC LIMIT 10`, today))
		if err != nil {
			return nil, err
		}
		rows, err := database.Collect[SupplierProduct](tx.Query(ctx, spSelect+` WHERE sp.is_active`))
		if err != nil {
			return nil, err
		}
		s.PriceIncreases = []Offer{}
		for _, sp := range rows {
			rate, err := h.ledger.TaxRate(ctx, tx, sp.TaxRateID)
			if err != nil {
				return nil, err
			}
			o := Landed(sp, sp.MinOrderQty, rate.RateBP, true, today)
			if o.PriceChangeBP != nil && *o.PriceChangeBP >= 500 {
				s.PriceIncreases = append(s.PriceIncreases, o)
			}
		}
		return s, nil
	})
}
