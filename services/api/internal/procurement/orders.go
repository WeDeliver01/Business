package procurement

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/business"
	"github.com/wedeliver01/business-os/services/api/internal/doclines"
	"github.com/wedeliver01/business-os/services/api/internal/expenses"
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

type OrderLine struct {
	ID                uuid.UUID  `json:"id" db:"id"`
	LineNo            int        `json:"line_no" db:"line_no"`
	ProductID         *uuid.UUID `json:"product_id" db:"product_id"`
	SupplierProductID *uuid.UUID `json:"supplier_product_id" db:"supplier_product_id"`
	Description       string     `json:"description" db:"description"`
	Quantity          money.Qty  `json:"quantity" db:"quantity"`
	UnitPriceCents    int64      `json:"unit_price_cents" db:"unit_price_cents"`
	TaxRateID         uuid.UUID  `json:"tax_rate_id" db:"tax_rate_id"`
	RateBP            int64      `json:"tax_rate_bp" db:"rate_bp"`
	AccountID         uuid.UUID  `json:"account_id" db:"account_id"`
	AccountName       string     `json:"account_name" db:"account_name"`
	QuantityReceived  money.Qty  `json:"quantity_received" db:"quantity_received"`
	QuantityBilled    money.Qty  `json:"quantity_billed" db:"quantity_billed"`
	SubtotalCents     int64      `json:"subtotal_cents" db:"-"`
	TaxCents          int64      `json:"tax_cents" db:"-"`
	TotalCents        int64      `json:"total_cents" db:"-"`
}

type BillRef struct {
	ID          uuid.UUID `json:"id" db:"id"`
	Number      string    `json:"number" db:"number"`
	Status      string    `json:"status" db:"status"`
	MatchStatus *string   `json:"match_status" db:"match_status"`
	TotalCents  int64     `json:"total_cents" db:"total_cents"`
}

type Order struct {
	ID                uuid.UUID   `json:"id" db:"id"`
	Number            string      `json:"number" db:"number"`
	SupplierID        uuid.UUID   `json:"supplier_id" db:"supplier_id"`
	SupplierName      string      `json:"supplier_name" db:"supplier_name"`
	Status            string      `json:"status" db:"status"`
	OrderDate         web.Date    `json:"order_date" db:"order_date"`
	ExpectedDate      *web.Date   `json:"expected_date" db:"expected_date"`
	DeliveryFeeCents  int64       `json:"delivery_fee_cents" db:"delivery_fee_cents"`
	SubtotalCents     int64       `json:"subtotal_cents" db:"subtotal_cents"`
	TaxCents          int64       `json:"tax_cents" db:"tax_cents"`
	TotalCents        int64       `json:"total_cents" db:"total_cents"`
	PurchaseRequestID *uuid.UUID  `json:"purchase_request_id" db:"purchase_request_id"`
	SupplierQuoteID   *uuid.UUID  `json:"supplier_quote_id" db:"supplier_quote_id"`
	CostCentreID      *uuid.UUID  `json:"cost_centre_id" db:"cost_centre_id"`
	ProjectID         *uuid.UUID  `json:"project_id" db:"project_id"`
	Notes             *string     `json:"notes" db:"notes"`
	CreatedBy         uuid.UUID   `json:"created_by" db:"created_by"`
	CreatedByName     string      `json:"created_by_name" db:"created_by_name"`
	SubmittedAt       *time.Time  `json:"submitted_at" db:"submitted_at"`
	ApprovedByName    *string     `json:"approved_by_name" db:"approved_by_name"`
	ApprovedAt        *time.Time  `json:"approved_at" db:"approved_at"`
	RejectedReason    *string     `json:"rejected_reason" db:"rejected_reason"`
	CreatedAt         time.Time   `json:"created_at" db:"created_at"`
	ThresholdCents    int64       `json:"approval_threshold_cents" db:"-"`
	Lines             []OrderLine `json:"lines,omitempty" db:"-"`
	Bills             []BillRef   `json:"bills,omitempty" db:"-"`
	DeliveryBilled    bool        `json:"delivery_billed" db:"-"`
}

const orderSelect = `
	SELECT o.id, o.number, o.supplier_id, s.name AS supplier_name, o.status, o.order_date, o.expected_date, o.delivery_fee_cents, o.subtotal_cents,
	       o.tax_cents, o.total_cents, o.purchase_request_id, o.supplier_quote_id, o.cost_centre_id, o.project_id, o.notes, o.created_by,
	       cu.full_name AS created_by_name, o.submitted_at, au.full_name AS approved_by_name, o.approved_at, o.rejected_reason, o.created_at
	FROM purchase_orders o JOIN suppliers s ON s.id = o.supplier_id JOIN users cu ON cu.id = o.created_by LEFT JOIN users au ON au.id = o.approved_by`

func (h *Handler) loadOrder(ctx context.Context, tx pgx.Tx, id uuid.UUID, lock bool) (*Order, error) {
	q := orderSelect + ` WHERE o.id = $1`
	if lock {
		q += ` FOR UPDATE OF o`
	}
	o, err := database.One[Order](tx.Query(ctx, q, id))
	if database.NotFound(err) {
		return nil, httpx.NotFound("purchase order")
	}
	if err != nil {
		return nil, err
	}
	o.Lines, err = database.Collect[OrderLine](tx.Query(ctx, `
		SELECT l.id, l.line_no, l.product_id, l.supplier_product_id, l.description, l.quantity, l.unit_price_cents, l.tax_rate_id, t.rate_bp,
		       l.account_id, a.name AS account_name, l.quantity_received, l.quantity_billed
		FROM purchase_order_lines l JOIN tax_rates t ON t.id = l.tax_rate_id JOIN accounts a ON a.id = l.account_id
		WHERE l.purchase_order_id = $1 ORDER BY l.line_no`, id))
	if err != nil {
		return nil, err
	}
	for i := range o.Lines {
		l := &o.Lines[i]
		a := money.PriceLine(l.Quantity, l.UnitPriceCents, 0, l.RateBP, false)
		l.SubtotalCents, l.TaxCents, l.TotalCents = a.Subtotal, a.Tax, a.Total
	}
	o.Bills, err = database.Collect[BillRef](tx.Query(ctx, `SELECT id, number, status, match_status, total_cents FROM bills WHERE purchase_order_id = $1 ORDER BY created_at`, id))
	if err != nil {
		return nil, err
	}
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM bill_lines bl JOIN bills b ON b.id = bl.bill_id
		WHERE b.purchase_order_id = $1 AND b.status <> 'void' AND bl.purchase_order_line_id IS NULL)`, id).Scan(&o.DeliveryBilled); err != nil {
		return nil, err
	}
	s, err := business.LoadSettings(ctx, tx)
	o.ThresholdCents = s.POApprovalThresholdCents
	return &o, err
}

func (h *Handler) listOrders(w http.ResponseWriter, r *http.Request) {
	status := web.QString(r, "status")
	supplier, err := web.QUUID(r, "supplier_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Order], error) {
		rows, err := database.Collect[Order](tx.Query(ctx, orderSelect+`
			WHERE ($1 = '' OR o.status = $1 OR ($1 = 'late' AND o.status IN ('approved','partially_received') AND o.expected_date < $3::date))
			  AND ($2::uuid IS NULL OR o.supplier_id = $2) ORDER BY o.order_date DESC, o.created_at DESC LIMIT 500`, status, supplier, web.Today()))
		return httpx.List[Order]{Data: rows}, err
	})
}

func (h *Handler) getOrder(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Order, error) {
		return h.loadOrder(ctx, tx, id, false)
	})
}

type OrderLineInput struct {
	ProductID         *uuid.UUID `json:"product_id"`
	SupplierProductID *uuid.UUID `json:"supplier_product_id"`
	Description       string     `json:"description"`
	Quantity          money.Qty  `json:"quantity"`
	UnitPriceCents    *int64     `json:"unit_price_cents"`
	TaxRateID         *uuid.UUID `json:"tax_rate_id"`
	AccountID         *uuid.UUID `json:"account_id"`
}

type OrderInput struct {
	SupplierID       uuid.UUID        `json:"supplier_id"`
	OrderDate        web.Date         `json:"order_date"`
	ExpectedDate     *web.Date        `json:"expected_date"`
	DeliveryFeeCents int64            `json:"delivery_fee_cents"`
	CostCentreID     *uuid.UUID       `json:"cost_centre_id"`
	ProjectID        *uuid.UUID       `json:"project_id"`
	Notes            *string          `json:"notes"`
	Lines            []OrderLineInput `json:"lines"`
	Submit           bool             `json:"submit"`
}

func (in OrderInput) Validate() map[string]string {
	v := validate.V{}
	if in.SupplierID == uuid.Nil {
		v.Add("supplier_id", "is required")
	}
	if in.OrderDate.IsZero() {
		v.Add("order_date", "is required")
	}
	if in.ExpectedDate != nil && !in.OrderDate.IsZero() && in.ExpectedDate.Before(in.OrderDate.Time) {
		v.Add("expected_date", "cannot be before the order date")
	}
	if in.DeliveryFeeCents < 0 {
		v.Add("delivery_fee_cents", "must not be negative")
	}
	if len(in.Lines) == 0 {
		v.Add("lines", "add at least one line")
	}
	return v.Result()
}

// saveOrder prices and writes a draft order. Catalogue lines fill in their supplier's price,
// product and tax rate; an inclusive catalogue price is converted to its VAT-exclusive amount.
func (h *Handler) saveOrder(ctx context.Context, tx pgx.Tx, p *authz.Principal, id *uuid.UUID, in OrderInput, requestID, quoteID *uuid.UUID) (*Order, error) {
	cos, err := h.ledger.SystemAccount(ctx, tx, ledger.KeyCostOfSales)
	if err != nil {
		return nil, err
	}
	inputs := make([]doclines.Input, len(in.Lines))
	spIDs := make([]*uuid.UUID, len(in.Lines))
	for i, l := range in.Lines {
		if l.SupplierProductID != nil {
			sp, err := database.One[SupplierProduct](tx.Query(ctx, spSelect+` WHERE sp.id = $1`, *l.SupplierProductID))
			if database.NotFound(err) {
				return nil, httpx.Invalid(map[string]string{fmt.Sprintf("lines[%d].supplier_product_id", i): "not found"})
			}
			if err != nil {
				return nil, err
			}
			if sp.SupplierID != in.SupplierID {
				return nil, httpx.Invalid(map[string]string{fmt.Sprintf("lines[%d].supplier_product_id", i): "belongs to another supplier"})
			}
			if l.ProductID == nil {
				l.ProductID = sp.ProductID
			}
			if strings.TrimSpace(l.Description) == "" {
				l.Description = sp.Name
			}
			if l.TaxRateID == nil {
				l.TaxRateID = &sp.TaxRateID
			}
			if l.UnitPriceCents == nil {
				rate, err := h.ledger.TaxRate(ctx, tx, *l.TaxRateID)
				if err != nil {
					return nil, err
				}
				unit := money.PriceLine(money.QtyFromInt(1), sp.UnitPriceCents, 0, rate.RateBP, sp.PriceIncludesVAT).Subtotal
				l.UnitPriceCents = &unit
			}
		}
		if l.AccountID == nil && l.ProductID == nil {
			l.AccountID = &cos
		}
		inputs[i] = doclines.Input{ProductID: l.ProductID, Description: l.Description, Quantity: l.Quantity, UnitPriceCents: l.UnitPriceCents,
			AccountID: l.AccountID, TaxRateID: l.TaxRateID}
		spIDs[i] = l.SupplierProductID
	}
	priced, totals, err := doclines.Price(ctx, tx, h.ledger, doclines.Purchases, false, inputs)
	if err != nil {
		return nil, err
	}
	if in.DeliveryFeeCents > 0 {
		d := money.PriceLine(money.QtyFromInt(1), in.DeliveryFeeCents, 0, priced[0].TaxRateBP, false)
		totals.Subtotal += d.Subtotal
		totals.Tax += d.Tax
		totals.Total += d.Total
	}
	var orderID uuid.UUID
	if id == nil {
		number, _, err := numbering.Next(ctx, tx, p.BusinessID, "PO")
		if err != nil {
			return nil, err
		}
		if err := tx.QueryRow(ctx, `INSERT INTO purchase_orders (business_id, number, supplier_id, status, order_date, expected_date, delivery_fee_cents,
			subtotal_cents, tax_cents, total_cents, purchase_request_id, supplier_quote_id, cost_centre_id, project_id, notes, created_by)
			VALUES ($1,$2,$3,'draft',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
			p.BusinessID, number, in.SupplierID, in.OrderDate, in.ExpectedDate, in.DeliveryFeeCents, totals.Subtotal, totals.Tax, totals.Total,
			requestID, quoteID, in.CostCentreID, in.ProjectID, in.Notes, p.UserID).Scan(&orderID); err != nil {
			return nil, err
		}
	} else {
		orderID = *id
		if _, err := tx.Exec(ctx, `UPDATE purchase_orders SET supplier_id = $2, order_date = $3, expected_date = $4, delivery_fee_cents = $5,
			subtotal_cents = $6, tax_cents = $7, total_cents = $8, cost_centre_id = $9, project_id = $10, notes = $11 WHERE id = $1`,
			orderID, in.SupplierID, in.OrderDate, in.ExpectedDate, in.DeliveryFeeCents, totals.Subtotal, totals.Tax, totals.Total,
			in.CostCentreID, in.ProjectID, in.Notes); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM purchase_order_lines WHERE purchase_order_id = $1`, orderID); err != nil {
			return nil, err
		}
	}
	for i, l := range priced {
		if _, err := tx.Exec(ctx, `INSERT INTO purchase_order_lines (business_id, purchase_order_id, line_no, product_id, supplier_product_id, description,
			quantity, unit_price_cents, tax_rate_id, account_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
			p.BusinessID, orderID, l.LineNo, l.ProductID, spIDs[i], l.Description, l.Quantity, l.UnitPriceCents, l.TaxRateID, l.AccountID); err != nil {
			return nil, err
		}
	}
	return h.loadOrder(ctx, tx, orderID, false)
}

func (h *Handler) createOrder(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in OrderInput) (*Order, error) {
		o, err := h.saveOrder(ctx, tx, p, nil, in, nil, nil)
		if err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "purchase_order.create", "purchase_order", o.ID.String(), nil, in); err != nil {
			return nil, err
		}
		if in.Submit {
			return h.submit(ctx, tx, p, o.ID)
		}
		return o, nil
	})
}

func (h *Handler) updateOrder(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in OrderInput) (*Order, error) {
		cur, err := h.loadOrder(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if cur.Status != "draft" {
			return nil, httpx.Conflict("not_draft", "only draft orders can be edited")
		}
		o, err := h.saveOrder(ctx, tx, p, &id, in, cur.PurchaseRequestID, cur.SupplierQuoteID)
		if err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "purchase_order.update", "purchase_order", id.String(), cur, in); err != nil {
			return nil, err
		}
		if in.Submit {
			return h.submit(ctx, tx, p, id)
		}
		return o, nil
	})
}

func (h *Handler) deleteOrder(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 204, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		cur, err := h.loadOrder(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if cur.Status != "draft" || len(cur.Bills) > 0 {
			return nil, httpx.Conflict("not_draft", "only unbilled drafts can be deleted; cancel the order instead")
		}
		if cur.SupplierQuoteID != nil {
			if _, err := tx.Exec(ctx, `UPDATE supplier_quotes SET status = 'received' WHERE id = $1`, cur.SupplierQuoteID); err != nil {
				return nil, err
			}
		}
		if _, err := tx.Exec(ctx, `DELETE FROM purchase_orders WHERE id = $1`, id); err != nil {
			return nil, err
		}
		return nil, audit.Record(ctx, tx, "purchase_order.delete", "purchase_order", id.String(), cur, nil)
	})
}

// submit sends a draft for approval when its total reaches the business threshold; below it
// the order is approved at once.
func (h *Handler) submit(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID) (*Order, error) {
	o, err := h.loadOrder(ctx, tx, id, true)
	if err != nil {
		return nil, err
	}
	if o.Status != "draft" {
		return nil, httpx.Conflict("not_draft", "this order is already %s", strings.ReplaceAll(o.Status, "_", " "))
	}
	if o.TotalCents >= o.ThresholdCents {
		if _, err := tx.Exec(ctx, `UPDATE purchase_orders SET status = 'pending_approval', submitted_at = now(), rejected_reason = NULL WHERE id = $1`, id); err != nil {
			return nil, err
		}
		if err := business.Notify(ctx, tx, authz.ProcurementApprove, "purchase_order", fmt.Sprintf("%s for %s needs approval", o.Number, money.Format(o.TotalCents)),
			o.SupplierName, "/procurement/orders/"+id.String()); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "purchase_order.submit", "purchase_order", id.String(), nil, map[string]any{"total_cents": o.TotalCents}); err != nil {
			return nil, err
		}
	} else {
		if _, err := tx.Exec(ctx, `UPDATE purchase_orders SET status = 'approved', submitted_at = now(), approved_at = now(), rejected_reason = NULL WHERE id = $1`, id); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "purchase_order.auto_approve", "purchase_order", id.String(), nil,
			map[string]any{"total_cents": o.TotalCents, "threshold_cents": o.ThresholdCents}); err != nil {
			return nil, err
		}
	}
	return h.loadOrder(ctx, tx, id, false)
}

func (h *Handler) submitOrder(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Order, error) {
		return h.submit(ctx, tx, p, id)
	})
}

func (h *Handler) approveOrder(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Order, error) {
		o, err := h.loadOrder(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if o.Status != "pending_approval" {
			return nil, httpx.Conflict("not_pending", "only orders awaiting approval can be approved")
		}
		if err := segregate(ctx, tx, p, o.CreatedBy, "purchase order"); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE purchase_orders SET status = 'approved', approved_by = $2, approved_at = now() WHERE id = $1`, id, p.UserID); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "purchase_order.approve", "purchase_order", id.String(), nil, map[string]any{"total_cents": o.TotalCents}); err != nil {
			return nil, err
		}
		return h.loadOrder(ctx, tx, id, false)
	})
}

type ReasonInput struct {
	Reason string `json:"reason"`
}

func (in ReasonInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("reason", in.Reason)
	return v.Result()
}

func (h *Handler) rejectOrder(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ReasonInput) (*Order, error) {
		o, err := h.loadOrder(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if o.Status != "pending_approval" {
			return nil, httpx.Conflict("not_pending", "only orders awaiting approval can be rejected")
		}
		if _, err := tx.Exec(ctx, `UPDATE purchase_orders SET status = 'draft', rejected_reason = $2 WHERE id = $1`, id, strings.TrimSpace(in.Reason)); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "purchase_order.reject", "purchase_order", id.String(), nil, in); err != nil {
			return nil, err
		}
		return h.loadOrder(ctx, tx, id, false)
	})
}

func (h *Handler) cancelOrder(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ReasonInput) (*Order, error) {
		o, err := h.loadOrder(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		for _, l := range o.Lines {
			if l.QuantityReceived > 0 || l.QuantityBilled > 0 {
				return nil, httpx.Conflict("has_activity", "goods were received or billed on this order; close it instead")
			}
		}
		if o.Status == "cancelled" || o.Status == "closed" {
			return nil, httpx.Conflict("finished", "this order is already %s", o.Status)
		}
		if _, err := tx.Exec(ctx, `UPDATE purchase_orders SET status = 'cancelled', cancelled_at = now(), notes = concat_ws(E'\n', notes, 'Cancelled: ' || $2) WHERE id = $1`,
			id, strings.TrimSpace(in.Reason)); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "purchase_order.cancel", "purchase_order", id.String(), o.Status, in); err != nil {
			return nil, err
		}
		return h.loadOrder(ctx, tx, id, false)
	})
}

// closeOrder ends an order that will not be completed, releasing its remaining commitment.
func (h *Handler) closeOrder(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Order, error) {
		tag, err := tx.Exec(ctx, `UPDATE purchase_orders SET status = 'closed' WHERE id = $1 AND status IN ('approved','partially_received','received')`, id)
		if err == nil && tag.RowsAffected() == 0 {
			return nil, httpx.Conflict("not_open", "only approved orders can be closed")
		}
		if err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "purchase_order.close", "purchase_order", id.String(), nil, nil); err != nil {
			return nil, err
		}
		return h.loadOrder(ctx, tx, id, false)
	})
}

// ---- goods receipts --------------------------------------------------------------------------

type ReceiptLineInput struct {
	PurchaseOrderLineID uuid.UUID `json:"purchase_order_line_id"`
	QuantityReceived    money.Qty `json:"quantity_received"`
	QuantityRejected    money.Qty `json:"quantity_rejected"`
	Note                *string   `json:"note"`
}

type ReceiptInput struct {
	ReceivedDate web.Date           `json:"received_date"`
	Notes        *string            `json:"notes"`
	Lines        []ReceiptLineInput `json:"lines"`
}

func (in ReceiptInput) Validate() map[string]string {
	v := validate.V{}
	if in.ReceivedDate.IsZero() {
		v.Add("received_date", "is required")
	}
	for i, l := range in.Lines {
		if l.QuantityReceived < 0 || l.QuantityRejected < 0 {
			v.Add(fmt.Sprintf("lines[%d]", i), "quantities must not be negative")
		}
	}
	return v.Result()
}

type Receipt struct {
	ID              uuid.UUID `json:"id" db:"id"`
	Number          string    `json:"number" db:"number"`
	PurchaseOrderID uuid.UUID `json:"purchase_order_id" db:"purchase_order_id"`
	OrderNumber     string    `json:"purchase_order_number" db:"order_number"`
	SupplierName    string    `json:"supplier_name" db:"supplier_name"`
	ReceivedDate    web.Date  `json:"received_date" db:"received_date"`
	Notes           *string   `json:"notes" db:"notes"`
	ReceivedByName  string    `json:"received_by_name" db:"received_by_name"`
	RejectedQty     money.Qty `json:"quantity_rejected" db:"rejected"`
	CreatedAt       time.Time `json:"created_at" db:"created_at"`
}

// receive records a goods receipt. Accepted quantity (received less rejected) counts against
// the order; with no lines given, everything still outstanding is received in full.
func (h *Handler) receive(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ReceiptInput) (*Order, error) {
		o, err := h.loadOrder(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if o.Status != "approved" && o.Status != "partially_received" {
			return nil, httpx.Conflict("not_receivable", "goods can only be received against an approved order")
		}
		if in.ReceivedDate.Before(o.OrderDate.Time) {
			return nil, httpx.Invalid(map[string]string{"received_date": "cannot be before the order date"})
		}
		byID := map[uuid.UUID]*OrderLine{}
		for i := range o.Lines {
			byID[o.Lines[i].ID] = &o.Lines[i]
		}
		if len(in.Lines) == 0 {
			for _, l := range o.Lines {
				if out := l.Quantity - l.QuantityReceived; out > 0 {
					in.Lines = append(in.Lines, ReceiptLineInput{PurchaseOrderLineID: l.ID, QuantityReceived: out})
				}
			}
		}
		number, _, err := numbering.Next(ctx, tx, p.BusinessID, "GRN")
		if err != nil {
			return nil, err
		}
		var grnID uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO goods_receipts (business_id, number, purchase_order_id, received_date, notes, received_by)
			VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, p.BusinessID, number, id, in.ReceivedDate, in.Notes, p.UserID).Scan(&grnID); err != nil {
			return nil, err
		}
		var any bool
		for i, rl := range in.Lines {
			l, ok := byID[rl.PurchaseOrderLineID]
			if !ok {
				return nil, httpx.Invalid(map[string]string{fmt.Sprintf("lines[%d].purchase_order_line_id", i): "is not a line on this order"})
			}
			if rl.QuantityRejected > rl.QuantityReceived {
				return nil, httpx.Invalid(map[string]string{fmt.Sprintf("lines[%d].quantity_rejected", i): "cannot exceed the quantity received"})
			}
			accepted := rl.QuantityReceived - rl.QuantityRejected
			if l.QuantityReceived+accepted > l.Quantity {
				return nil, httpx.Invalid(map[string]string{fmt.Sprintf("lines[%d].quantity_received", i): fmt.Sprintf("only %s of %s is still outstanding",
					(l.Quantity - l.QuantityReceived).String(), l.Description)})
			}
			if rl.QuantityReceived == 0 {
				continue
			}
			any = true
			var grlID uuid.UUID
			if err := tx.QueryRow(ctx, `INSERT INTO goods_receipt_lines (business_id, goods_receipt_id, purchase_order_line_id, quantity_received, quantity_rejected, note)
				VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, p.BusinessID, grnID, l.ID, rl.QuantityReceived, rl.QuantityRejected, rl.Note).Scan(&grlID); err != nil {
				return nil, err
			}
			// Accepted quantities of stock-tracked items enter stock. Quantities only: receiving
			// goods posts nothing to the ledger; the supplier bill does that.
			if l.ProductID != nil && accepted > 0 {
				if _, err := tx.Exec(ctx, `INSERT INTO stock_movements (business_id, product_id, kind, quantity, reason, goods_receipt_line_id, project_id, occurred_at, created_by)
					SELECT $1, pr.id, 'receipt', $3, $4, $5, $6, $7::date, $8 FROM products pr WHERE pr.id = $2 AND pr.track_stock`,
					p.BusinessID, *l.ProductID, accepted, "Received on "+number, grlID, o.ProjectID, in.ReceivedDate, p.UserID); err != nil {
					return nil, err
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE purchase_order_lines SET quantity_received = quantity_received + $2 WHERE id = $1`, l.ID, accepted); err != nil {
				return nil, err
			}
			l.QuantityReceived += accepted
		}
		if !any {
			return nil, httpx.Invalid(map[string]string{"lines": "nothing was received"})
		}
		status := "received"
		for _, l := range o.Lines {
			if l.QuantityReceived < l.Quantity {
				status = "partially_received"
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE purchase_orders SET status = $2 WHERE id = $1`, id, status); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "goods_receipt.create", "goods_receipt", grnID.String(), nil, in); err != nil {
			return nil, err
		}
		return h.loadOrder(ctx, tx, id, false)
	})
}

func (h *Handler) listReceipts(w http.ResponseWriter, r *http.Request) {
	order, err := web.QUUID(r, "purchase_order_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Receipt], error) {
		rows, err := database.Collect[Receipt](tx.Query(ctx, `
			SELECT g.id, g.number, g.purchase_order_id, o.number AS order_number, s.name AS supplier_name, g.received_date, g.notes,
			       u.full_name AS received_by_name, g.created_at,
			       coalesce((SELECT sum(quantity_rejected) FROM goods_receipt_lines gl WHERE gl.goods_receipt_id = g.id), 0) AS rejected
			FROM goods_receipts g JOIN purchase_orders o ON o.id = g.purchase_order_id JOIN suppliers s ON s.id = o.supplier_id
			JOIN users u ON u.id = g.received_by WHERE ($1::uuid IS NULL OR g.purchase_order_id = $1)
			ORDER BY g.received_date DESC, g.created_at DESC LIMIT 500`, order))
		return httpx.List[Receipt]{Data: rows}, err
	})
}

// ---- bill from order (three-way match) -------------------------------------------------------

type BillLineInput struct {
	PurchaseOrderLineID uuid.UUID `json:"purchase_order_line_id"`
	Quantity            money.Qty `json:"quantity"`
	UnitPriceCents      *int64    `json:"unit_price_cents"`
}

type BillFromOrderInput struct {
	SupplierReference string          `json:"supplier_reference"`
	BillDate          web.Date        `json:"bill_date"`
	DueDate           web.Date        `json:"due_date"`
	Lines             []BillLineInput `json:"lines"`
	DeliveryCents     *int64          `json:"delivery_cents"`
	Post              bool            `json:"post"`
}

func (in BillFromOrderInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("supplier_reference", in.SupplierReference)
	if in.BillDate.IsZero() {
		v.Add("bill_date", "is required")
	}
	return v.Result()
}

type MatchResult struct {
	Bill   *expenses.Bill `json:"bill"`
	Status string         `json:"match_status"`
	Notes  []string       `json:"match_notes"`
	Posted bool           `json:"posted"`
}

// billOrder raises the supplier's bill against an order and checks it three ways: the billed
// quantity against goods received and not yet billed, and the billed price against the order.
// A matching bill can be posted at once; a bill with variances stays a draft for review.
func (h *Handler) billOrder(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in BillFromOrderInput) (*MatchResult, error) {
		o, err := h.loadOrder(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if o.Status != "approved" && o.Status != "partially_received" && o.Status != "received" {
			return nil, httpx.Conflict("not_billable", "only approved orders can be billed")
		}
		byID := map[uuid.UUID]*OrderLine{}
		for i := range o.Lines {
			byID[o.Lines[i].ID] = &o.Lines[i]
		}
		if len(in.Lines) == 0 {
			for _, l := range o.Lines {
				if q := l.QuantityReceived - l.QuantityBilled; q > 0 {
					in.Lines = append(in.Lines, BillLineInput{PurchaseOrderLineID: l.ID, Quantity: q})
				}
			}
			if len(in.Lines) == 0 {
				return nil, httpx.Conflict("nothing_to_bill", "nothing has been received that is not already billed; give lines to bill ahead of receipt")
			}
		}
		notes := []string{}
		var lines []doclines.Input
		for i, bl := range in.Lines {
			l, ok := byID[bl.PurchaseOrderLineID]
			if !ok {
				return nil, httpx.Invalid(map[string]string{fmt.Sprintf("lines[%d].purchase_order_line_id", i): "is not a line on this order"})
			}
			if bl.Quantity <= 0 {
				return nil, httpx.Invalid(map[string]string{fmt.Sprintf("lines[%d].quantity", i): "must be greater than zero"})
			}
			if l.QuantityBilled+bl.Quantity > l.Quantity {
				return nil, httpx.Invalid(map[string]string{fmt.Sprintf("lines[%d].quantity", i): fmt.Sprintf("only %s of %s is left to bill on this order",
					(l.Quantity - l.QuantityBilled).String(), l.Description)})
			}
			if open := l.QuantityReceived - l.QuantityBilled; bl.Quantity > open {
				notes = append(notes, fmt.Sprintf("%s: billed %s but %s received and not yet billed", l.Description, bl.Quantity.String(), open.String()))
			}
			price := l.UnitPriceCents
			if bl.UnitPriceCents != nil && *bl.UnitPriceCents != l.UnitPriceCents {
				price = *bl.UnitPriceCents
				notes = append(notes, fmt.Sprintf("%s: billed at %s, ordered at %s", l.Description, money.Format(price), money.Format(l.UnitPriceCents)))
			}
			lid, acct, rate := l.ID, l.AccountID, l.TaxRateID
			lines = append(lines, doclines.Input{ProductID: l.ProductID, PurchaseOrderLineID: &lid, Description: l.Description, Quantity: bl.Quantity,
				UnitPriceCents: &price, AccountID: &acct, TaxRateID: &rate, CostCentreID: o.CostCentreID, ProjectID: o.ProjectID})
			if _, err := tx.Exec(ctx, `UPDATE purchase_order_lines SET quantity_billed = quantity_billed + $2 WHERE id = $1`, l.ID, bl.Quantity); err != nil {
				return nil, err
			}
		}
		delivery := int64(0)
		if !o.DeliveryBilled && o.DeliveryFeeCents > 0 {
			delivery = o.DeliveryFeeCents
		}
		if in.DeliveryCents != nil {
			if *in.DeliveryCents != delivery {
				notes = append(notes, fmt.Sprintf("delivery billed at %s, expected %s", money.Format(*in.DeliveryCents), money.Format(delivery)))
			}
			delivery = *in.DeliveryCents
		}
		if delivery > 0 {
			acct, rate := o.Lines[0].AccountID, o.Lines[0].TaxRateID
			lines = append(lines, doclines.Input{Description: "Delivery", Quantity: money.QtyFromInt(1), UnitPriceCents: &delivery, AccountID: &acct,
				TaxRateID: &rate, CostCentreID: o.CostCentreID, ProjectID: o.ProjectID})
		}
		status := "matched"
		if len(notes) > 0 {
			status = "variance"
		}
		joined := strings.Join(notes, "; ")
		ref := strings.TrimSpace(in.SupplierReference)
		bill, err := h.expenses.Create(ctx, tx, p, expenses.BillInput{SupplierID: o.SupplierID, SupplierReference: &ref, BillDate: in.BillDate,
			DueDate: in.DueDate, Notes: &o.Number, Lines: lines, PurchaseOrderID: &o.ID, MatchStatus: &status, MatchNotes: &joined})
		if err != nil {
			return nil, err
		}
		res := &MatchResult{Bill: bill, Status: status, Notes: notes}
		if in.Post && status == "matched" {
			if res.Bill, err = h.expenses.Post(ctx, tx, p, bill.ID); err != nil {
				return nil, err
			}
			res.Posted = true
		}
		if status == "variance" {
			if err := business.Notify(ctx, tx, authz.PurchasesManage, "bill_variance", "Bill for "+o.Number+" does not match the order", joined,
				"/expenses/"+bill.ID.String()); err != nil {
				return nil, err
			}
		}
		if err := audit.Record(ctx, tx, "purchase_order.bill", "purchase_order", id.String(), nil, map[string]any{"bill_id": bill.ID, "match": status, "notes": notes}); err != nil {
			return nil, err
		}
		return res, nil
	})
}
