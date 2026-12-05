// Package inventory tracks stock quantities for products marked track_stock. Movements are an
// append-only ledger of quantities: they are not valued and never post to the general ledger.
// Valuation (FIFO or weighted average) waits for an approved accounting policy.
package inventory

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
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/notify"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct{ db *database.DB }

func NewHandler(db *database.DB) *Handler { return &Handler{db: db} }

func (h *Handler) Routes(r chi.Router) {
	view := authz.Require(authz.InventoryView)
	manage := authz.Require(authz.InventoryManage)
	r.With(view).Get("/stock", h.levels)
	r.With(view).Get("/stock/{productID}", h.item)
	r.With(manage).Patch("/stock/{productID}/settings", h.settings)
	r.With(view).Get("/stock-movements", h.movements)
	r.With(manage).Post("/stock-movements", h.record)
	r.With(manage).Post("/stocktakes", h.stocktake)
}

const Disclaimer = "Quantities only. Stock is not valued and stock movements do not post to the ledger."

type Level struct {
	ProductID           uuid.UUID  `json:"product_id" db:"product_id"`
	SKU                 *string    `json:"sku" db:"sku"`
	Name                string     `json:"name" db:"name"`
	Unit                string     `json:"unit" db:"unit"`
	Category            *string    `json:"category" db:"category"`
	TrackStock          bool       `json:"track_stock" db:"track_stock"`
	OnHand              money.Qty  `json:"on_hand" db:"on_hand"`
	OnOrder             money.Qty  `json:"on_order" db:"on_order"`
	ReorderPoint        *money.Qty `json:"reorder_point" db:"reorder_point"`
	ReorderQuantity     *money.Qty `json:"reorder_quantity" db:"reorder_quantity"`
	BelowReorder        bool       `json:"below_reorder" db:"below_reorder"`
	PreferredSupplierID *uuid.UUID `json:"preferred_supplier_id" db:"preferred_supplier_id"`
	PreferredSupplier   *string    `json:"preferred_supplier_name" db:"preferred_supplier_name"`
	LastMovementAt      *time.Time `json:"last_movement_at" db:"last_movement_at"`
	IsActive            bool       `json:"is_active" db:"is_active"`
}

// on_order counts approved, not yet received purchase order quantities.
const levelSelect = `
	WITH oh AS (SELECT product_id, sum(quantity) AS on_hand, max(occurred_at) AS last_at FROM stock_movements GROUP BY product_id),
	     oo AS (SELECT l.product_id, sum(l.quantity - l.quantity_received) AS on_order
	            FROM purchase_order_lines l JOIN purchase_orders o ON o.id = l.purchase_order_id
	            WHERE o.status IN ('approved','partially_received') AND l.product_id IS NOT NULL GROUP BY l.product_id)
	SELECT p.id AS product_id, p.sku, p.name, p.unit, p.category, p.track_stock, coalesce(oh.on_hand, 0) AS on_hand, coalesce(oo.on_order, 0) AS on_order,
	       p.reorder_point, p.reorder_quantity, (p.reorder_point IS NOT NULL AND coalesce(oh.on_hand, 0) <= p.reorder_point) AS below_reorder,
	       p.preferred_supplier_id, s.name AS preferred_supplier_name, oh.last_at AS last_movement_at, p.is_active
	FROM products p LEFT JOIN oh ON oh.product_id = p.id LEFT JOIN oo ON oo.product_id = p.id LEFT JOIN suppliers s ON s.id = p.preferred_supplier_id`

type Levels struct {
	Data       []Level `json:"data"`
	Disclaimer string  `json:"disclaimer"`
}

func (h *Handler) levels(w http.ResponseWriter, r *http.Request) {
	q, category, filter := web.QString(r, "q"), web.QString(r, "category"), web.QString(r, "filter")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Levels, error) {
		rows, err := database.Collect[Level](tx.Query(ctx, levelSelect+`
			WHERE p.kind = 'product' AND ($3 = 'untracked' OR p.track_stock) AND ($3 <> 'untracked' OR NOT p.track_stock) AND p.is_active
			  AND ($1 = '' OR p.name ILIKE '%' || $1 || '%' OR p.sku ILIKE '%' || $1 || '%')
			  AND ($2 = '' OR p.category = $2)
			  AND ($3 <> 'reorder' OR (p.reorder_point IS NOT NULL AND coalesce(oh.on_hand, 0) <= p.reorder_point))
			  AND ($3 <> 'negative' OR coalesce(oh.on_hand, 0) < 0)
			ORDER BY below_reorder DESC, p.name LIMIT 1000`, q, category, filter))
		return Levels{Data: rows, Disclaimer: Disclaimer}, err
	})
}

type Movement struct {
	ID            uuid.UUID  `json:"id" db:"id"`
	ProductID     uuid.UUID  `json:"product_id" db:"product_id"`
	ProductName   string     `json:"product_name" db:"product_name"`
	Unit          string     `json:"unit" db:"unit"`
	Kind          string     `json:"kind" db:"kind"`
	Quantity      money.Qty  `json:"quantity" db:"quantity"`
	Reason        *string    `json:"reason" db:"reason"`
	GoodsReceipt  *string    `json:"goods_receipt_number" db:"goods_receipt_number"`
	PurchaseOrder *uuid.UUID `json:"purchase_order_id" db:"purchase_order_id"`
	ProjectID     *uuid.UUID `json:"project_id" db:"project_id"`
	ProjectName   *string    `json:"project_name" db:"project_name"`
	OccurredAt    time.Time  `json:"occurred_at" db:"occurred_at"`
	CreatedByName string     `json:"created_by_name" db:"created_by_name"`
}

const movementSelect = `
	SELECT m.id, m.product_id, p.name AS product_name, p.unit, m.kind, m.quantity, m.reason, g.number AS goods_receipt_number, g.purchase_order_id,
	       m.project_id, pj.name AS project_name, m.occurred_at, u.full_name AS created_by_name
	FROM stock_movements m JOIN products p ON p.id = m.product_id JOIN users u ON u.id = m.created_by
	LEFT JOIN goods_receipt_lines gl ON gl.id = m.goods_receipt_line_id LEFT JOIN goods_receipts g ON g.id = gl.goods_receipt_id
	LEFT JOIN projects pj ON pj.id = m.project_id`

func (h *Handler) movements(w http.ResponseWriter, r *http.Request) {
	product, err := web.QUUID(r, "product_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	project, err := web.QUUID(r, "project_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	kind := web.QString(r, "kind")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Movement], error) {
		rows, err := database.Collect[Movement](tx.Query(ctx, movementSelect+`
			WHERE ($1::uuid IS NULL OR m.product_id = $1) AND ($2::uuid IS NULL OR m.project_id = $2) AND ($3 = '' OR m.kind = $3)
			ORDER BY m.occurred_at DESC, m.created_at DESC LIMIT 500`, product, project, kind))
		return httpx.List[Movement]{Data: rows}, err
	})
}

type Item struct {
	Level
	Movements  []Movement `json:"movements"`
	Disclaimer string     `json:"disclaimer"`
	CanManage  bool       `json:"can_manage"`
}

func loadItem(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID) (Item, error) {
	l, err := database.One[Level](tx.Query(ctx, levelSelect+` WHERE p.id = $1 AND p.kind = 'product'`, id))
	if database.NotFound(err) {
		return Item{}, httpx.NotFound("product")
	}
	if err != nil {
		return Item{}, err
	}
	it := Item{Level: l, Disclaimer: Disclaimer, CanManage: p.Can(authz.InventoryManage)}
	it.Movements, err = database.Collect[Movement](tx.Query(ctx, movementSelect+` WHERE m.product_id = $1 ORDER BY m.occurred_at DESC, m.created_at DESC LIMIT 200`, id))
	return it, err
}

func (h *Handler) item(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "productID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Item, error) {
		return loadItem(ctx, tx, p, id)
	})
}

type SettingsInput struct {
	TrackStock          *bool      `json:"track_stock"`
	ReorderPoint        *money.Qty `json:"reorder_point"`
	ReorderQuantity     *money.Qty `json:"reorder_quantity"`
	PreferredSupplierID *uuid.UUID `json:"preferred_supplier_id"`
	Category            *string    `json:"category"`
	Description         *string    `json:"description"`
	ClearReorder        bool       `json:"clear_reorder"`
}

func (h *Handler) settings(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "productID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in SettingsInput) (Item, error) {
		before, err := loadItem(ctx, tx, p, id)
		if err != nil {
			return before, err
		}
		v := validate.V{}
		if in.ReorderPoint != nil && *in.ReorderPoint < 0 {
			v.Add("reorder_point", "cannot be negative")
		}
		if in.ReorderQuantity != nil && *in.ReorderQuantity <= 0 {
			v.Add("reorder_quantity", "must be more than zero")
		}
		if in.TrackStock != nil && !*in.TrackStock && before.OnHand != 0 {
			v.Add("track_stock", "stock on hand must be zero before tracking stops; record an adjustment first")
		}
		if f := v.Result(); f != nil {
			return before, httpx.Invalid(f)
		}
		_, err = tx.Exec(ctx, `UPDATE products SET track_stock = coalesce($2, track_stock),
			reorder_point = CASE WHEN $8 THEN NULL ELSE coalesce($3, reorder_point) END,
			reorder_quantity = CASE WHEN $8 THEN NULL ELSE coalesce($4, reorder_quantity) END,
			preferred_supplier_id = coalesce($5, preferred_supplier_id), category = coalesce($6, category), description = coalesce($7, description)
			WHERE id = $1`, id, in.TrackStock, in.ReorderPoint, in.ReorderQuantity, in.PreferredSupplierID, in.Category, in.Description, in.ClearReorder)
		if pe, ok := database.PgError(err); ok && pe.Code == "23503" {
			return before, httpx.Invalid(map[string]string{"preferred_supplier_id": "is not a supplier of this business"})
		}
		if err != nil {
			return before, err
		}
		after, err := loadItem(ctx, tx, p, id)
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "stock.settings", "product", id.String(), before.Level, after.Level)
	})
}

// MovementInput records a manual movement. Quantity is the amount moved and is always positive;
// the kind decides the direction: opening, receipt and return add stock, issue removes it, and
// an adjustment goes in the direction given by Direction ("in" or "out").
type MovementInput struct {
	ProductID  uuid.UUID  `json:"product_id"`
	Kind       string     `json:"kind"`
	Quantity   money.Qty  `json:"quantity"`
	Direction  string     `json:"direction"`
	Reason     *string    `json:"reason"`
	ProjectID  *uuid.UUID `json:"project_id"`
	OccurredOn *web.Date  `json:"occurred_on"`
}

func (h *Handler) record(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in MovementInput) (Item, error) {
		v := validate.V{}
		v.OneOf("kind", in.Kind, "opening", "receipt", "issue", "adjustment", "return")
		if in.Quantity <= 0 {
			v.Add("quantity", "must be more than zero")
		}
		if in.Kind == "adjustment" {
			v.OneOf("direction", in.Direction, "in", "out")
			if in.Reason == nil || strings.TrimSpace(*in.Reason) == "" {
				v.Add("reason", "say why stock is adjusted")
			}
		}
		if in.OccurredOn != nil && in.OccurredOn.After(web.Today()) {
			v.Add("occurred_on", "cannot be in the future")
		}
		if f := v.Result(); f != nil {
			return Item{}, httpx.Invalid(f)
		}
		it, err := loadItem(ctx, tx, p, in.ProductID)
		if err != nil {
			if _, ok := err.(*httpx.Error); ok {
				return it, httpx.Invalid(map[string]string{"product_id": "is not a stock item of this business"})
			}
			return it, err
		}
		if !it.TrackStock {
			return it, httpx.Unprocessable("not_tracked", "turn on stock tracking for %s first", it.Name)
		}
		if in.Kind == "opening" {
			var has bool
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM stock_movements WHERE product_id = $1)`, in.ProductID).Scan(&has); err != nil {
				return it, err
			}
			if has {
				return it, httpx.Conflict("has_movements", "opening stock can only be the first movement; use a stocktake or adjustment")
			}
		}
		qty := in.Quantity
		if in.Kind == "issue" || (in.Kind == "adjustment" && in.Direction == "out") {
			qty = -qty
			if it.OnHand+qty < 0 {
				return it, httpx.Unprocessable("insufficient_stock", "only %s %s on hand", it.OnHand.String(), it.Unit)
			}
		}
		at := time.Now()
		if in.OccurredOn != nil && !in.OccurredOn.IsZero() && !sameDay(in.OccurredOn.Time, web.Today()) {
			at = in.OccurredOn.Time.Add(12 * time.Hour)
		}
		var id uuid.UUID
		err = tx.QueryRow(ctx, `INSERT INTO stock_movements (business_id, product_id, kind, quantity, reason, project_id, occurred_at, created_by)
			VALUES ($1,$2,$3,$4,nullif($5,''),$6,$7,$8) RETURNING id`, p.BusinessID, in.ProductID, in.Kind, qty, deref(in.Reason), in.ProjectID, at, p.UserID).Scan(&id)
		if pe, ok := database.PgError(err); ok && pe.Code == "23503" {
			return it, httpx.Invalid(map[string]string{"project_id": "is not a project of this business"})
		}
		if err != nil {
			return it, err
		}
		after, err := loadItem(ctx, tx, p, in.ProductID)
		if err != nil {
			return after, err
		}
		if !it.BelowReorder && after.BelowReorder {
			if err := notify.Holders(ctx, tx, authz.ProcurementRequest, notify.Msg{Kind: "stock.reorder", Title: "Below reorder point: " + it.Name,
				Body: after.OnHand.String() + " " + it.Unit + " on hand", Link: "/inventory/" + it.ProductID.String(), EntityType: "product", EntityID: &it.ProductID}); err != nil {
				return after, err
			}
		}
		return after, audit.Record(ctx, tx, "stock.movement", "product", in.ProductID.String(), nil,
			map[string]any{"movement_id": id, "kind": in.Kind, "quantity": qty.String(), "reason": in.Reason})
	})
}

type CountLine struct {
	ProductID uuid.UUID `json:"product_id"`
	Counted   money.Qty `json:"counted"`
}

type StocktakeInput struct {
	Reason string      `json:"reason"`
	Lines  []CountLine `json:"lines"`
}

type StocktakeResult struct {
	Adjusted   int                 `json:"adjusted"`
	Unchanged  int                 `json:"unchanged"`
	Variances  []StocktakeVariance `json:"variances"`
	Disclaimer string              `json:"disclaimer"`
}

type StocktakeVariance struct {
	ProductID uuid.UUID `json:"product_id"`
	Name      string    `json:"name"`
	Expected  money.Qty `json:"expected"`
	Counted   money.Qty `json:"counted"`
	Variance  money.Qty `json:"variance"`
}

// stocktake records counted quantities: each line whose count differs from the system figure
// gets one stocktake movement for the difference.
func (h *Handler) stocktake(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in StocktakeInput) (StocktakeResult, error) {
		res := StocktakeResult{Variances: []StocktakeVariance{}, Disclaimer: Disclaimer}
		v := validate.V{}
		v.Required("reason", strings.TrimSpace(in.Reason))
		if len(in.Lines) == 0 {
			v.Add("lines", "count at least one item")
		}
		seen := map[uuid.UUID]bool{}
		for _, l := range in.Lines {
			if l.Counted < 0 {
				v.Add("lines", "counts cannot be negative")
			}
			if seen[l.ProductID] {
				v.Add("lines", "each item can be counted once per stocktake")
			}
			seen[l.ProductID] = true
		}
		if f := v.Result(); f != nil {
			return res, httpx.Invalid(f)
		}
		for _, l := range in.Lines {
			// Serialise against concurrent movements on the same product.
			if _, err := tx.Exec(ctx, `SELECT 1 FROM products WHERE id = $1 FOR UPDATE`, l.ProductID); err != nil {
				return res, err
			}
			it, err := database.One[Level](tx.Query(ctx, levelSelect+` WHERE p.id = $1 AND p.kind = 'product'`, l.ProductID))
			if database.NotFound(err) || (err == nil && !it.TrackStock) {
				return res, httpx.Invalid(map[string]string{"lines": "an item is not a tracked stock item of this business"})
			}
			if err != nil {
				return res, err
			}
			diff := l.Counted - it.OnHand
			if diff == 0 {
				res.Unchanged++
				continue
			}
			if _, err := tx.Exec(ctx, `INSERT INTO stock_movements (business_id, product_id, kind, quantity, reason, created_by) VALUES ($1,$2,'stocktake',$3,$4,$5)`,
				p.BusinessID, l.ProductID, diff, strings.TrimSpace(in.Reason), p.UserID); err != nil {
				return res, err
			}
			res.Adjusted++
			res.Variances = append(res.Variances, StocktakeVariance{ProductID: l.ProductID, Name: it.Name, Expected: it.OnHand, Counted: l.Counted, Variance: diff})
		}
		return res, audit.Record(ctx, tx, "stock.stocktake", "stocktake", "", nil, map[string]any{"reason": in.Reason, "variances": res.Variances})
	})
}

func sameDay(a, b time.Time) bool {
	return a.Year() == b.Year() && a.YearDay() == b.YearDay()
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return strings.TrimSpace(*s)
}
