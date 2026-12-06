package stores

import (
	"bytes"
	"fmt"
	"github.com/wedeliver01/business-os/services/api/internal/billing"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/crypto"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
)

// Amount is a money amount in the push format: a JSON number (149.95) or a decimal string
// ("149.95"), in rand, never in cents.
type Amount int64

func (a *Amount) UnmarshalJSON(b []byte) error {
	s := strings.Trim(string(bytes.TrimSpace(b)), `"`)
	if s == "null" {
		*a = 0
		return nil
	}
	c, err := cents(s)
	if err != nil {
		return err
	}
	*a = Amount(c)
	return nil
}

// Quantity accepts a JSON number or a decimal string.
type Quantity money.Qty

func (q *Quantity) UnmarshalJSON(b []byte) error {
	s := strings.Trim(string(bytes.TrimSpace(b)), `"`)
	v, err := money.ParseQty(s)
	if err != nil {
		return fmt.Errorf("%q is not a quantity", s)
	}
	*q = Quantity(v)
	return nil
}

type PushCustomer struct {
	Name  string `json:"name"`
	Email string `json:"email"`
}

type PushItem struct {
	Name      string   `json:"name"`
	SKU       string   `json:"sku"`
	Quantity  Quantity `json:"quantity"`
	UnitPrice Amount   `json:"unit_price"`
	Total     Amount   `json:"total"`
}

// PushOrder is one order in the custom store format. id is the store's own order id and makes a
// push idempotent: sending the same order again updates it.
type PushOrder struct {
	ID        string        `json:"id"`
	Number    string        `json:"number"`
	CreatedAt time.Time     `json:"created_at"`
	UpdatedAt *time.Time    `json:"updated_at"`
	Status    string        `json:"status"`
	Currency  string        `json:"currency"`
	Customer  *PushCustomer `json:"customer"`
	Subtotal  Amount        `json:"subtotal"`
	Discount  Amount        `json:"discount"`
	Shipping  Amount        `json:"shipping"`
	Tax       Amount        `json:"tax"`
	Total     Amount        `json:"total"`
	Refunded  Amount        `json:"refunded"`
	Items     []PushItem    `json:"items"`
}

type PushOrders struct {
	Orders []PushOrder `json:"orders"`
}

type PushProduct struct {
	ID            string    `json:"id"`
	Name          string    `json:"name"`
	SKU           string    `json:"sku"`
	Price         *Amount   `json:"price"`
	StockQuantity *Quantity `json:"stock_quantity"`
	Status        string    `json:"status"`
}

type PushProducts struct {
	Products []PushProduct `json:"products"`
}

type PushProblem struct {
	Index   int    `json:"index"`
	ID      string `json:"id"`
	Message string `json:"message"`
}

// PushResult says what was saved. Orders with problems are skipped and listed; the rest are saved.
type PushResult struct {
	Received      int           `json:"received"`
	Saved         int           `json:"saved"`
	New           int           `json:"new"`
	Changed       int           `json:"changed"`
	EntriesPosted int           `json:"entries_posted"`
	Problems      []PushProblem `json:"problems"`
}

const maxPush = 200

func (o PushOrder) normalise() (Order, string) {
	if strings.TrimSpace(o.ID) == "" {
		return Order{}, "id is required"
	}
	if len(o.ID) > 100 {
		return Order{}, "id is longer than 100 characters"
	}
	if o.CreatedAt.IsZero() {
		return Order{}, "created_at is required, as an ISO 8601 time such as 2026-12-01T14:30:00+02:00"
	}
	if o.CreatedAt.After(time.Now().Add(24 * time.Hour)) {
		return Order{}, "created_at is in the future"
	}
	switch o.Status {
	case "pending", "paid", "partially_refunded", "refunded", "cancelled":
	default:
		return Order{}, "status must be pending, paid, partially_refunded, refunded or cancelled"
	}
	if o.Total < 0 || o.Refunded < 0 || o.Tax < 0 {
		return Order{}, "total, tax and refunded cannot be negative"
	}
	if int64(o.Refunded) > int64(o.Total) {
		return Order{}, "refunded is more than the total"
	}
	cur := strings.ToUpper(strings.TrimSpace(o.Currency))
	if cur == "" {
		cur = "ZAR"
	}
	if len(cur) != 3 {
		return Order{}, "currency must be a three-letter code such as ZAR"
	}
	out := Order{ExternalID: strings.TrimSpace(o.ID), Number: strings.TrimSpace(o.Number), PlacedAt: o.CreatedAt.UTC(), UpdatedAt: o.UpdatedAt,
		PlatformStatus: o.Status, State: o.Status, Currency: cur, Subtotal: int64(o.Subtotal), Discount: int64(o.Discount),
		Shipping: int64(o.Shipping), Tax: int64(o.Tax), Total: int64(o.Total), Refunded: int64(o.Refunded)}
	if out.Number == "" {
		out.Number = out.ExternalID
	}
	if o.Status == "refunded" && out.Refunded == 0 {
		out.Refunded = out.Total
	}
	if o.Customer != nil {
		out.CustomerName, out.CustomerEmail = strings.TrimSpace(o.Customer.Name), strings.TrimSpace(o.Customer.Email)
		if out.CustomerEmail != "" && !strings.Contains(out.CustomerEmail, "@") {
			return Order{}, "customer.email is not an email address"
		}
	}
	var sub int64
	for i, it := range o.Items {
		if strings.TrimSpace(it.Name) == "" {
			return Order{}, fmt.Sprintf("items[%d].name is required", i)
		}
		q := money.Qty(it.Quantity)
		if q == 0 {
			q = money.QtyFromInt(1)
		}
		total := int64(it.Total)
		if total == 0 && it.UnitPrice != 0 {
			total = money.Extend(q, int64(it.UnitPrice))
		}
		sub += total
		out.Lines = append(out.Lines, OrderLine{Name: it.Name, SKU: strings.TrimSpace(it.SKU), Quantity: q, UnitPrice: int64(it.UnitPrice), Total: total})
	}
	if out.Subtotal == 0 {
		out.Subtotal = sub
	}
	return out, ""
}

// pushStore authenticates a push: the store must be a connected custom store of that business and
// the bearer key must be its current key.
func (h *Handler) pushStore(w http.ResponseWriter, r *http.Request) (*storeRow, bool) {
	bid, err1 := uuid.Parse(chi.URLParam(r, "businessID"))
	sid, err2 := uuid.Parse(chi.URLParam(r, "storeID"))
	key, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if err1 != nil || err2 != nil || !ok || strings.TrimSpace(key) == "" {
		httpx.Fail(w, r, httpx.E(http.StatusUnauthorized, "unauthorized", "send the store's push key as: Authorization: Bearer <key>"))
		return nil, false
	}
	if ok, wait := h.limiter.Allow(sid.String()); !ok {
		w.Header().Set("Retry-After", strconv.Itoa(int(wait.Seconds())+1))
		httpx.Fail(w, r, httpx.E(http.StatusTooManyRequests, "rate_limited", "too many pushes; send orders in batches of up to %d", maxPush))
		return nil, false
	}
	var st *storeRow
	err := h.db.Tx(r.Context(), database.Scope{BusinessID: bid}, func(tx pgx.Tx) error {
		var id uuid.UUID
		err := tx.QueryRow(r.Context(), `SELECT id FROM stores WHERE id = $1 AND platform = 'custom' AND status <> 'disconnected' AND ingest_key_hash = $2`,
			sid, crypto.Hash(strings.TrimSpace(key))).Scan(&id)
		if err != nil {
			return err
		}
		if ok, err := billing.BusinessHasAccess(r.Context(), tx); err != nil {
			return err
		} else if !ok {
			return billing.ErrMembershipRequired()
		}
		st, err = loadStore(r.Context(), tx, id)
		return err
	})
	if err != nil {
		if database.NotFound(err) {
			httpx.Fail(w, r, httpx.E(http.StatusUnauthorized, "unauthorized", "the push key is not valid for this store"))
		} else {
			httpx.Fail(w, r, err)
		}
		return nil, false
	}
	if st.Status == "paused" {
		httpx.Fail(w, r, httpx.Conflict("paused", "this store is paused in Mind your Business; resume it to accept orders"))
		return nil, false
	}
	return st, true
}

func (h *Handler) ingestOrders(w http.ResponseWriter, r *http.Request) {
	st, ok := h.pushStore(w, r)
	if !ok {
		return
	}
	var in PushOrders
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if len(in.Orders) > maxPush {
		httpx.Fail(w, r, httpx.Unprocessable("too_many", "send at most %d orders at a time", maxPush))
		return
	}
	res := PushResult{Received: len(in.Orders), Problems: []PushProblem{}}
	var orders []Order
	for i, po := range in.Orders {
		o, problem := po.normalise()
		if problem != "" {
			res.Problems = append(res.Problems, PushProblem{Index: i, ID: po.ID, Message: problem})
			continue
		}
		orders = append(orders, o)
	}
	ctx := asOwner(r.Context(), st)
	started := time.Now()
	err := h.db.Tx(ctx, database.Scope{BusinessID: st.BusinessID}, func(tx pgx.Tx) error {
		run := &SyncRun{}
		if err := h.svc.save(ctx, tx, st, orders, run); err != nil {
			return err
		}
		if err := h.svc.apply(ctx, tx, st, run); err != nil {
			return err
		}
		res.Saved, res.New, res.Changed, res.EntriesPosted = len(orders), run.OrdersNew, run.OrdersChanged, run.EntriesPosted
		_, err := h.svc.recordRun(ctx, tx, st, "push", started, run, nil)
		return err
	})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, res)
}

func (h *Handler) ingestProducts(w http.ResponseWriter, r *http.Request) {
	st, ok := h.pushStore(w, r)
	if !ok {
		return
	}
	var in PushProducts
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if len(in.Products) > 1000 {
		httpx.Fail(w, r, httpx.Unprocessable("too_many", "send at most 1000 products at a time"))
		return
	}
	res := PushResult{Received: len(in.Products), Problems: []PushProblem{}}
	var products []Product
	for i, pp := range in.Products {
		if strings.TrimSpace(pp.ID) == "" || strings.TrimSpace(pp.Name) == "" {
			res.Problems = append(res.Problems, PushProblem{Index: i, ID: pp.ID, Message: "id and name are required"})
			continue
		}
		p := Product{ExternalID: strings.TrimSpace(pp.ID), Name: strings.TrimSpace(pp.Name), SKU: strings.TrimSpace(pp.SKU), Status: pp.Status}
		if pp.Price != nil {
			v := int64(*pp.Price)
			p.Price = &v
		}
		if pp.StockQuantity != nil {
			q := money.Qty(*pp.StockQuantity)
			p.Stock = &q
		}
		products = append(products, p)
	}
	ctx := asOwner(r.Context(), st)
	started := time.Now()
	err := h.db.Tx(ctx, database.Scope{BusinessID: st.BusinessID}, func(tx pgx.Tx) error {
		run := &SyncRun{}
		if err := h.svc.saveProducts(ctx, tx, st, products, run); err != nil {
			return err
		}
		res.Saved = len(products)
		_, err := h.svc.recordRun(ctx, tx, st, "push", started, run, nil)
		return err
	})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, res)
}
