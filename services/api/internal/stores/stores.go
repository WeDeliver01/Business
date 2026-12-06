// Package stores connects online stores to a business: WooCommerce and Shopify stores are read
// through their APIs on a schedule, and custom-built stores push their orders to an endpoint with
// a key of their own. Orders and products are kept as the store reported them. What follows from
// an order is the owner's choice per store: a paid order can post a sale to the books (and a
// refund its reversal), the buyer can be linked to a customer, and sold items can be issued from
// stock.
package stores

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/crypto"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/ratelimit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
	"github.com/wedeliver01/business-os/services/api/internal/reports"
)

type Service struct {
	db           *database.DB
	ledger       *ledger.Service
	sealer       *crypto.Sealer
	http         *http.Client
	tokens       *tokenCache
	every        time.Duration
	allowPrivate bool
	publicAPI    string
}

type Handler struct {
	db      *database.DB
	svc     *Service
	limiter *ratelimit.Limiter
}

func NewHandler(db *database.DB, l *ledger.Service, cfg config.Config) (*Handler, error) {
	sealer, err := crypto.NewSealer(cfg.EncryptionKey)
	if err != nil {
		return nil, err
	}
	svc := &Service{db: db, ledger: l, sealer: sealer, http: newHTTPClient(cfg.StoreAllowPrivateHosts), tokens: &tokenCache{m: map[string]cachedToken{}},
		every: cfg.StoreSyncInterval, allowPrivate: cfg.StoreAllowPrivateHosts, publicAPI: strings.TrimRight(cfg.PublicURL, "/") + "/api/v1"}
	return &Handler{db: db, svc: svc, limiter: ratelimit.New(120, 60)}, nil
}

func (h *Handler) Service() *Service { return h.svc }

// PublicRoutes are called by a custom-built store's own server with the store's push key.
func (h *Handler) PublicRoutes(r chi.Router) {
	r.Post("/businesses/{businessID}/stores/{storeID}/ingest/orders", h.ingestOrders)
	r.Post("/businesses/{businessID}/stores/{storeID}/ingest/products", h.ingestProducts)
}

func (h *Handler) Routes(r chi.Router) {
	view, manage := authz.Require(authz.StoresView), authz.Require(authz.StoresManage)
	r.With(view).Get("/stores", h.list)
	r.With(manage).Post("/stores", h.connect)
	r.With(view).Get("/stores/{id}", h.get)
	r.With(manage).Patch("/stores/{id}", h.update)
	r.With(manage).Delete("/stores/{id}", h.disconnect)
	r.With(manage).Post("/stores/{id}/sync", h.sync)
	r.With(manage).Post("/stores/{id}/key", h.rotateKey)
	r.With(view).Get("/stores/{id}/orders", h.orders)
	r.With(view).Get("/stores/{id}/products", h.products)
	r.With(view).Get("/stores/{id}/runs", h.runs)
	r.With(view).Get("/store-orders/{id}", h.order)
}

// ---------------------------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------------------------

// Store is a connected store with its settings and headline figures. Sales are order totals
// less refunds, including VAT and shipping, for paid orders, by the date the order was placed.
type Store struct {
	ID                 uuid.UUID  `json:"id" db:"id"`
	Platform           string     `json:"platform" db:"platform"`
	Name               string     `json:"name" db:"name"`
	URL                *string    `json:"url" db:"url"`
	CredentialHint     *string    `json:"credential_hint" db:"credential_hint"`
	Status             string     `json:"status" db:"status"`
	SyncFrom           web.Date   `json:"sync_from" db:"sync_from"`
	PostToBooks        bool       `json:"post_to_books" db:"post_to_books"`
	DepositAccountID   *uuid.UUID `json:"deposit_account_id" db:"deposit_account_id"`
	DepositAccountName *string    `json:"deposit_account_name" db:"deposit_account_name"`
	IncomeAccountID    *uuid.UUID `json:"income_account_id" db:"income_account_id"`
	IncomeAccountName  *string    `json:"income_account_name" db:"income_account_name"`
	LinkCustomers      bool       `json:"link_customers" db:"link_customers"`
	TrackStock         bool       `json:"track_stock" db:"track_stock"`
	LastSyncedAt       *time.Time `json:"last_synced_at" db:"last_synced_at"`
	LastError          *string    `json:"last_error" db:"last_error"`
	CreatedAt          time.Time  `json:"created_at" db:"created_at"`
	OrdersMonth        int64      `json:"orders_month" db:"orders_month"`
	SalesMonthCents    int64      `json:"sales_month_cents" db:"sales_month_cents"`
	SalesYearCents     int64      `json:"sales_year_cents" db:"sales_year_cents"`
	AwaitingPayment    int64      `json:"awaiting_payment" db:"awaiting_payment"`
	OrdersTotal        int64      `json:"orders_total" db:"orders_total"`
	IngestURL          *string    `json:"ingest_url" db:"-"`
}

// Connected is a store just connected, or whose push key was just replaced. The key is shown
// this once and only its hash is kept.
type Connected struct {
	Store
	IngestKey *string `json:"ingest_key"`
}

type DayPoint struct {
	Date       web.Date `json:"date" db:"date"`
	Orders     int64    `json:"orders" db:"orders"`
	SalesCents int64    `json:"sales_cents" db:"sales_cents"`
}

type TopProduct struct {
	Name       string    `json:"name" db:"name"`
	SKU        *string   `json:"sku" db:"sku"`
	Quantity   money.Qty `json:"quantity" db:"quantity"`
	SalesCents int64     `json:"sales_cents" db:"sales_cents"`
}

type StoreDetail struct {
	Store
	MonthFrom   web.Date     `json:"month_from"`
	YearFrom    web.Date     `json:"year_from"`
	Daily       []DayPoint   `json:"daily"`
	TopProducts []TopProduct `json:"top_products"`
	Products    int64        `json:"products"`
}

type OrderRow struct {
	ID            uuid.UUID  `json:"id" db:"id"`
	StoreID       uuid.UUID  `json:"store_id" db:"store_id"`
	Number        string     `json:"number" db:"number"`
	PlacedAt      time.Time  `json:"placed_at" db:"placed_at"`
	OrderDate     web.Date   `json:"order_date" db:"order_date"`
	State         string     `json:"state" db:"state"`
	Status        string     `json:"platform_status" db:"platform_status"`
	Currency      string     `json:"currency" db:"currency"`
	CustomerName  *string    `json:"customer_name" db:"customer_name"`
	CustomerEmail *string    `json:"customer_email" db:"customer_email"`
	CustomerID    *uuid.UUID `json:"customer_id" db:"customer_id"`
	ItemCount     money.Qty  `json:"item_count" db:"item_count"`
	TotalCents    int64      `json:"total_cents" db:"total_cents"`
	RefundedCents int64      `json:"refunded_cents" db:"refunded_cents"`
	SaleEntryID   *uuid.UUID `json:"sale_entry_id" db:"sale_entry_id"`
	PostNote      *string    `json:"post_note" db:"post_note"`
}

type OrderLineRow struct {
	LineNo         int        `json:"line_no" db:"line_no"`
	Name           string     `json:"name" db:"name"`
	SKU            *string    `json:"sku" db:"sku"`
	Quantity       money.Qty  `json:"quantity" db:"quantity"`
	UnitPriceCents int64      `json:"unit_price_cents" db:"unit_price_cents"`
	TotalCents     int64      `json:"total_cents" db:"total_cents"`
	ProductID      *uuid.UUID `json:"product_id" db:"product_id"`
}

type OrderEntry struct {
	ID          uuid.UUID `json:"id" db:"id"`
	EntryNumber int64     `json:"entry_number" db:"entry_number"`
	EntryDate   web.Date  `json:"entry_date" db:"entry_date"`
	SourceType  string    `json:"source_type" db:"source_type"`
	Description string    `json:"description" db:"description"`
}

type OrderDetail struct {
	OrderRow
	StoreName     string         `json:"store_name"`
	SubtotalCents int64          `json:"subtotal_cents"`
	DiscountCents int64          `json:"discount_cents"`
	ShippingCents int64          `json:"shipping_cents"`
	TaxCents      int64          `json:"tax_cents"`
	Lines         []OrderLineRow `json:"lines"`
	Entries       []OrderEntry   `json:"entries"`
}

type StoreProduct struct {
	ID            uuid.UUID  `json:"id" db:"id"`
	ExternalID    string     `json:"external_id" db:"external_id"`
	Name          string     `json:"name" db:"name"`
	SKU           *string    `json:"sku" db:"sku"`
	PriceCents    *int64     `json:"price_cents" db:"price_cents"`
	StockQuantity *money.Qty `json:"stock_quantity" db:"stock_quantity"`
	Status        *string    `json:"status" db:"status"`
	ProductID     *uuid.UUID `json:"product_id" db:"product_id"`
	ProductName   *string    `json:"product_name" db:"product_name"`
	OnHand        *money.Qty `json:"on_hand" db:"on_hand"`
	SoldMonth     money.Qty  `json:"sold_month" db:"sold_month"`
	UpdatedAt     time.Time  `json:"updated_at" db:"updated_at"`
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

const storeSelect = `
	SELECT s.id, s.platform, s.name, s.url, s.credential_hint, s.status, s.sync_from, s.post_to_books, s.deposit_account_id,
	       b.name AS deposit_account_name, s.income_account_id, a.name AS income_account_name, s.link_customers, s.track_stock,
	       s.last_synced_at, s.last_error, s.created_at,
	       coalesce(x.orders_month, 0) AS orders_month, coalesce(x.sales_month, 0)::bigint AS sales_month_cents,
	       coalesce(x.sales_year, 0)::bigint AS sales_year_cents, coalesce(x.awaiting, 0) AS awaiting_payment, coalesce(x.orders_total, 0) AS orders_total
	FROM stores s
	LEFT JOIN bank_accounts b ON b.id = s.deposit_account_id
	LEFT JOIN accounts a ON a.id = s.income_account_id
	LEFT JOIN LATERAL (
	  SELECT count(*) FILTER (WHERE o.order_date >= $1 AND o.state <> 'cancelled') AS orders_month,
	         sum(o.total_cents - o.refunded_cents) FILTER (WHERE o.order_date >= $1 AND o.currency = 'ZAR' AND o.state IN ('paid','partially_refunded','refunded')) AS sales_month,
	         sum(o.total_cents - o.refunded_cents) FILTER (WHERE o.order_date >= $2 AND o.currency = 'ZAR' AND o.state IN ('paid','partially_refunded','refunded')) AS sales_year,
	         count(*) FILTER (WHERE o.state = 'pending') AS awaiting,
	         count(*) AS orders_total
	  FROM store_orders o WHERE o.store_id = s.id) x ON true`

func periods(ctx context.Context, tx pgx.Tx) (month, year time.Time, err error) {
	today := web.Today()
	var endMonth int
	if err = tx.QueryRow(ctx, `SELECT financial_year_end_month FROM businesses WHERE id = app_business_id()`).Scan(&endMonth); err != nil {
		return
	}
	return time.Date(today.Year(), today.Month(), 1, 0, 0, 0, 0, time.UTC), reports.FinancialYearStart(today, endMonth), nil
}

func (s *Service) ingestURL(businessID uuid.UUID, st *Store) {
	if st.Platform == "custom" && st.Status != "disconnected" {
		u := fmt.Sprintf("%s/businesses/%s/stores/%s/ingest/orders", s.publicAPI, businessID, st.ID)
		st.IngestURL = &u
	}
}

func (h *Handler) loadOne(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID) (Store, error) {
	month, year, err := periods(ctx, tx)
	if err != nil {
		return Store{}, err
	}
	st, err := database.One[Store](tx.Query(ctx, storeSelect+` WHERE s.id = $3`, month, year, id))
	if database.NotFound(err) {
		return st, httpx.NotFound("store")
	}
	if err == nil {
		h.svc.ingestURL(p.BusinessID, &st)
	}
	return st, err
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Store], error) {
		month, year, err := periods(ctx, tx)
		if err != nil {
			return httpx.List[Store]{}, err
		}
		rows, err := database.Collect[Store](tx.Query(ctx, storeSelect+` WHERE s.status <> 'disconnected' ORDER BY s.name`, month, year))
		for i := range rows {
			h.svc.ingestURL(p.BusinessID, &rows[i])
		}
		return httpx.List[Store]{Data: rows}, err
	})
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*StoreDetail, error) {
		st, err := h.loadOne(ctx, tx, p, id)
		if err != nil {
			return nil, err
		}
		month, year, err := periods(ctx, tx)
		if err != nil {
			return nil, err
		}
		d := &StoreDetail{Store: st, MonthFrom: web.D(month), YearFrom: web.D(year)}
		today := web.Today()
		d.Daily, err = database.Collect[DayPoint](tx.Query(ctx, `
			SELECT g.d::date AS date, count(o.id) FILTER (WHERE o.state <> 'cancelled') AS orders,
			       coalesce(sum(o.total_cents - o.refunded_cents) FILTER (WHERE o.currency = 'ZAR' AND o.state IN ('paid','partially_refunded','refunded')), 0)::bigint AS sales_cents
			FROM generate_series($2::date - 29, $2::date, interval '1 day') g(d)
			LEFT JOIN store_orders o ON o.store_id = $1 AND o.order_date = g.d::date
			GROUP BY g.d ORDER BY g.d`, id, today))
		if err != nil {
			return nil, err
		}
		d.TopProducts, err = database.Collect[TopProduct](tx.Query(ctx, `
			SELECT l.name, l.sku, sum(l.quantity) AS quantity, sum(l.total_cents)::bigint AS sales_cents
			FROM store_order_lines l JOIN store_orders o ON o.id = l.order_id
			WHERE o.store_id = $1 AND o.order_date >= $2 AND o.currency = 'ZAR' AND o.state IN ('paid','partially_refunded')
			GROUP BY l.name, l.sku ORDER BY sales_cents DESC LIMIT 8`, id, month))
		if err != nil {
			return nil, err
		}
		err = tx.QueryRow(ctx, `SELECT count(*) FROM store_products WHERE store_id = $1`, id).Scan(&d.Products)
		return d, err
	})
}

func (h *Handler) orders(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	state := web.QString(r, "state")
	q := web.QString(r, "q")
	from, err := web.QDate(r, "from", time.Time{})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	to, err := web.QDate(r, "to", time.Time{})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	limit, err := web.QInt(r, "limit", 100, 1, 500)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if state != "" && !slices.Contains([]string{"pending", "paid", "partially_refunded", "refunded", "cancelled", "not_posted"}, state) {
		httpx.Fail(w, r, httpx.BadRequest("invalid_query", "state is not one of the order states"))
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[OrderRow], error) {
		rows, err := database.Collect[OrderRow](tx.Query(ctx, `
			SELECT id, store_id, number, placed_at, order_date, state, platform_status, currency, customer_name, customer_email, customer_id,
			       item_count, total_cents, refunded_cents, sale_entry_id, post_note
			FROM store_orders WHERE store_id = $1
			  AND ($2 = '' OR state = $2 OR ($2 = 'not_posted' AND post_note IS NOT NULL))
			  AND ($3 = '' OR number ILIKE '%' || $3 || '%' OR customer_name ILIKE '%' || $3 || '%' OR customer_email ILIKE '%' || $3 || '%')
			  AND ($4::date IS NULL OR order_date >= $4) AND ($5::date IS NULL OR order_date <= $5)
			ORDER BY placed_at DESC LIMIT $6`, id, state, q, nullDate(from), nullDate(to), limit))
		return httpx.List[OrderRow]{Data: rows}, err
	})
}

func nullDate(t time.Time) *time.Time {
	if t.IsZero() {
		return nil
	}
	return &t
}

func (h *Handler) order(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*OrderDetail, error) {
		var d OrderDetail
		row, err := database.One[OrderRow](tx.Query(ctx, `
			SELECT id, store_id, number, placed_at, order_date, state, platform_status, currency, customer_name, customer_email, customer_id,
			       item_count, total_cents, refunded_cents, sale_entry_id, post_note FROM store_orders WHERE id = $1`, id))
		if database.NotFound(err) {
			return nil, httpx.NotFound("order")
		}
		if err != nil {
			return nil, err
		}
		d.OrderRow = row
		if err := tx.QueryRow(ctx, `SELECT s.name, o.subtotal_cents, o.discount_cents, o.shipping_cents, o.tax_cents
			FROM store_orders o JOIN stores s ON s.id = o.store_id WHERE o.id = $1`, id).Scan(&d.StoreName, &d.SubtotalCents, &d.DiscountCents, &d.ShippingCents, &d.TaxCents); err != nil {
			return nil, err
		}
		d.Lines, err = database.Collect[OrderLineRow](tx.Query(ctx, `SELECT line_no, name, sku, quantity, unit_price_cents, total_cents, product_id
			FROM store_order_lines WHERE order_id = $1 ORDER BY line_no`, id))
		if err != nil {
			return nil, err
		}
		if p.Can(authz.LedgerView) || p.Can(authz.SalesView) {
			d.Entries, err = database.Collect[OrderEntry](tx.Query(ctx, `SELECT id, entry_number, entry_date, source_type, description
				FROM journal_entries WHERE source_id = $1 AND source_type IN ('store_sale','store_refund') ORDER BY entry_number`, id))
		}
		return &d, err
	})
}

func (h *Handler) products(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[StoreProduct], error) {
		month, _, err := periods(ctx, tx)
		if err != nil {
			return httpx.List[StoreProduct]{}, err
		}
		rows, err := database.Collect[StoreProduct](tx.Query(ctx, `
			SELECT sp.id, sp.external_id, sp.name, sp.sku, sp.price_cents, sp.stock_quantity, sp.status, sp.product_id, pr.name AS product_name,
			       CASE WHEN pr.track_stock THEN (SELECT coalesce(sum(m.quantity), 0) FROM stock_movements m WHERE m.product_id = pr.id) END AS on_hand,
			       coalesce((SELECT sum(l.quantity) FROM store_order_lines l JOIN store_orders o ON o.id = l.order_id
			                 WHERE o.store_id = sp.store_id AND o.order_date >= $2 AND o.state IN ('paid','partially_refunded')
			                   AND (l.sku = sp.sku OR (sp.sku IS NULL AND l.name = sp.name))), 0) AS sold_month,
			       sp.updated_at
			FROM store_products sp LEFT JOIN products pr ON pr.id = sp.product_id
			WHERE sp.store_id = $1 ORDER BY sold_month DESC, sp.name LIMIT 1000`, id, month))
		return httpx.List[StoreProduct]{Data: rows}, err
	})
}

func (h *Handler) runs(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[SyncRun], error) {
		rows, err := database.Collect[SyncRun](tx.Query(ctx, `SELECT id, trigger, status, started_at, finished_at, orders_received, orders_new,
			orders_changed, products_received, entries_posted, error FROM store_sync_runs WHERE store_id = $1 ORDER BY started_at DESC LIMIT 30`, id))
		return httpx.List[SyncRun]{Data: rows}, err
	})
}

// ---------------------------------------------------------------------------------------------
// Connecting and settings
// ---------------------------------------------------------------------------------------------

type ConnectInput struct {
	Platform         string     `json:"platform"`
	Name             string     `json:"name"`
	URL              *string    `json:"url"`
	ConsumerKey      *string    `json:"consumer_key"`
	ConsumerSecret   *string    `json:"consumer_secret"`
	AccessToken      *string    `json:"access_token"`
	ClientID         *string    `json:"client_id"`
	ClientSecret     *string    `json:"client_secret"`
	SyncFrom         *web.Date  `json:"sync_from"`
	PostToBooks      bool       `json:"post_to_books"`
	DepositAccountID *uuid.UUID `json:"deposit_account_id"`
	IncomeAccountID  *uuid.UUID `json:"income_account_id"`
	LinkCustomers    *bool      `json:"link_customers"`
	TrackStock       bool       `json:"track_stock"`
}

func trim(p *string) string {
	if p == nil {
		return ""
	}
	return strings.TrimSpace(*p)
}

func (in ConnectInput) Validate() map[string]string {
	v := validate.V{}
	v.OneOf("platform", in.Platform, "woocommerce", "shopify", "custom")
	v.Required("name", in.Name)
	v.MaxLen("name", in.Name, 80)
	switch in.Platform {
	case "woocommerce":
		v.Required("url", trim(in.URL))
		v.Required("consumer_key", trim(in.ConsumerKey))
		v.Required("consumer_secret", trim(in.ConsumerSecret))
	case "shopify":
		v.Required("url", trim(in.URL))
		if trim(in.AccessToken) == "" && (trim(in.ClientID) == "" || trim(in.ClientSecret) == "") {
			v.Add("access_token", "enter the Admin API access token, or the app's client ID and secret")
		}
	}
	if in.SyncFrom != nil && in.SyncFrom.After(web.Today()) {
		v.Add("sync_from", "cannot be in the future")
	}
	return v.Result()
}

func (in ConnectInput) credentials() Credentials {
	return Credentials{ConsumerKey: trim(in.ConsumerKey), ConsumerSecret: trim(in.ConsumerSecret), AccessToken: trim(in.AccessToken),
		ClientID: trim(in.ClientID), ClientSecret: trim(in.ClientSecret)}
}

func hint(c Credentials) string {
	for _, s := range []string{c.ConsumerKey, c.AccessToken, c.ClientID} {
		if len(s) >= 4 {
			return "..." + s[len(s)-4:]
		}
	}
	return ""
}

// check reaches the store with the given address and key before anything is saved, so a typo
// is reported on the connect form rather than as a failed sync later.
func (s *Service) check(ctx context.Context, platform, url string, c Credentials) error {
	st := &storeRow{ID: uuid.New(), Platform: platform, URL: &url}
	plain, _ := json.Marshal(c)
	st.Credentials = s.sealer.Seal(plain)
	src, err := s.source(st)
	if err != nil {
		return err
	}
	_, err = src.fetch(ctx, time.Now().Add(-time.Hour), false)
	return err
}

func sourceFail(field string, err error) error {
	if se, ok := err.(*SourceError); ok {
		return httpx.Invalid(map[string]string{field: se.Msg})
	}
	return err
}

func (h *Handler) connect(w http.ResponseWriter, r *http.Request) {
	var in ConnectInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	p := authz.From(r.Context())
	if in.PostToBooks && !p.Can(authz.TransactionsManage) {
		httpx.Fail(w, r, httpx.Forbidden("posting store sales to the books needs permission to record income"))
		return
	}
	url := ""
	if in.Platform != "custom" {
		u, err := normaliseURL(in.Platform, trim(in.URL), h.svc.allowPrivate)
		if err != nil {
			httpx.Fail(w, r, httpx.Invalid(map[string]string{"url": err.Error()}))
			return
		}
		url = u
		ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
		err = h.svc.check(ctx, in.Platform, url, in.credentials())
		cancel()
		if err != nil {
			httpx.Fail(w, r, sourceFail("url", err))
			return
		}
	}
	web.Tx(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Connected, error) {
		from := web.Today().AddDate(0, 0, -30)
		if in.SyncFrom != nil && !in.SyncFrom.IsZero() {
			from = in.SyncFrom.Time
		}
		var creds []byte
		var credHint, key *string
		var hashBytes []byte
		if in.Platform == "custom" {
			k := "myb_" + crypto.Token(24)
			key = &k
			hashBytes = crypto.Hash(k)
			hh := "..." + k[len(k)-4:]
			credHint = &hh
		} else {
			c := in.credentials()
			plain, _ := json.Marshal(c)
			creds = h.svc.sealer.Seal(plain)
			hh := hint(c)
			credHint = &hh
		}
		link := in.LinkCustomers == nil || *in.LinkCustomers
		dep, inc, err := h.svc.postingAccounts(ctx, tx, in.PostToBooks, in.DepositAccountID, in.IncomeAccountID)
		if err != nil {
			return nil, err
		}
		var id uuid.UUID
		err = tx.QueryRow(ctx, `INSERT INTO stores (business_id, platform, name, url, credentials, credential_hint, ingest_key_hash, sync_from,
			post_to_books, deposit_account_id, income_account_id, link_customers, track_stock, created_by)
			VALUES ($1,$2,$3,nullif($4,''),$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
			p.BusinessID, in.Platform, strings.TrimSpace(in.Name), url, creds, credHint, hashBytes, from, in.PostToBooks, dep, inc, link, in.TrackStock, p.UserID).Scan(&id)
		if database.IsUnique(err, "stores_name") {
			return nil, httpx.Invalid(map[string]string{"name": "another store already has this name"})
		}
		if err != nil {
			return nil, err
		}
		if in.Platform != "custom" {
			if _, err := tx.Exec(ctx, `INSERT INTO store_sync_queue (store_id, business_id, next_run_at) VALUES ($1,$2,now())`, id, p.BusinessID); err != nil {
				return nil, err
			}
		}
		st, err := h.loadOne(ctx, tx, p, id)
		if err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "store.connect", "store", id.String(), nil, st); err != nil {
			return nil, err
		}
		return &Connected{Store: st, IngestKey: key}, nil
	})
}

// postingAccounts fills in where store sales go when posting is on: the everyday bank account
// and an "Online store sales" income source, created when it does not exist.
func (s *Service) postingAccounts(ctx context.Context, tx pgx.Tx, post bool, dep, inc *uuid.UUID) (*uuid.UUID, *uuid.UUID, error) {
	if dep != nil {
		var typ string
		err := tx.QueryRow(ctx, `SELECT account_type FROM bank_accounts WHERE id = $1 AND is_active`, *dep).Scan(&typ)
		if database.NotFound(err) || typ == "credit_card" || typ == "investment" {
			return nil, nil, httpx.Invalid(map[string]string{"deposit_account_id": "choose a bank, savings or cash account"})
		}
		if err != nil {
			return nil, nil, err
		}
	}
	if inc != nil {
		var typ string
		err := tx.QueryRow(ctx, `SELECT type FROM accounts WHERE id = $1 AND is_active`, *inc).Scan(&typ)
		if database.NotFound(err) || typ != "revenue" {
			return nil, nil, httpx.Invalid(map[string]string{"income_account_id": "choose an income source"})
		}
		if err != nil {
			return nil, nil, err
		}
	}
	if !post {
		return dep, inc, nil
	}
	if dep == nil {
		var id uuid.UUID
		err := tx.QueryRow(ctx, `SELECT id FROM bank_accounts WHERE is_active AND account_type IN ('current','cash','savings')
			ORDER BY CASE account_type WHEN 'current' THEN 1 WHEN 'cash' THEN 2 ELSE 3 END, created_at LIMIT 1`).Scan(&id)
		if database.NotFound(err) {
			return nil, nil, httpx.Invalid(map[string]string{"deposit_account_id": "add a bank account first, so store sales have somewhere to go"})
		}
		if err != nil {
			return nil, nil, err
		}
		dep = &id
	}
	if inc == nil {
		var id uuid.UUID
		err := tx.QueryRow(ctx, `SELECT id FROM accounts WHERE type = 'revenue' AND lower(name) = 'online store sales' LIMIT 1`).Scan(&id)
		if database.NotFound(err) {
			var code int
			if err := tx.QueryRow(ctx, `SELECT coalesce(max(code::int), 4099) + 1 FROM accounts WHERE code ~ '^[0-9]+$' AND code::int BETWEEN 4100 AND 4499`).Scan(&code); err != nil {
				return nil, nil, err
			}
			if code > 4499 {
				return nil, nil, httpx.Invalid(map[string]string{"income_account_id": "choose an income source"})
			}
			err = tx.QueryRow(ctx, `INSERT INTO accounts (business_id, code, name, type, subtype) VALUES (app_business_id(), $1, 'Online store sales', 'revenue', 'revenue') RETURNING id`,
				fmt.Sprint(code)).Scan(&id)
		}
		if err != nil {
			return nil, nil, err
		}
		inc = &id
	}
	return dep, inc, nil
}

type UpdateInput struct {
	Name             *string    `json:"name"`
	Status           *string    `json:"status"`
	URL              *string    `json:"url"`
	ConsumerKey      *string    `json:"consumer_key"`
	ConsumerSecret   *string    `json:"consumer_secret"`
	AccessToken      *string    `json:"access_token"`
	ClientID         *string    `json:"client_id"`
	ClientSecret     *string    `json:"client_secret"`
	PostToBooks      *bool      `json:"post_to_books"`
	DepositAccountID *uuid.UUID `json:"deposit_account_id"`
	IncomeAccountID  *uuid.UUID `json:"income_account_id"`
	LinkCustomers    *bool      `json:"link_customers"`
	TrackStock       *bool      `json:"track_stock"`
}

func (in UpdateInput) Validate() map[string]string {
	v := validate.V{}
	if in.Name != nil {
		v.Required("name", *in.Name)
		v.MaxLen("name", *in.Name, 80)
	}
	if in.Status != nil {
		v.OneOf("status", *in.Status, "active", "paused")
	}
	return v.Result()
}

func (in UpdateInput) newCredentials() bool {
	return trim(in.ConsumerKey) != "" || trim(in.ConsumerSecret) != "" || trim(in.AccessToken) != "" || trim(in.ClientID) != "" || trim(in.ClientSecret) != "" || in.URL != nil
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var in UpdateInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	p := authz.From(r.Context())
	if in.PostToBooks != nil && *in.PostToBooks && !p.Can(authz.TransactionsManage) {
		httpx.Fail(w, r, httpx.Forbidden("posting store sales to the books needs permission to record income"))
		return
	}
	// New keys or a new address are tried against the store before they are saved.
	var sealed []byte
	var newURL, newHint string
	if in.newCredentials() {
		var cur *storeRow
		if err := h.db.Tx(r.Context(), p.Scope(), func(tx pgx.Tx) (err error) {
			cur, err = loadStore(r.Context(), tx, id)
			return err
		}); err != nil {
			httpx.Fail(w, r, err)
			return
		}
		if cur.Platform == "custom" {
			httpx.Fail(w, r, httpx.Invalid(map[string]string{"url": "a custom store pushes its orders; replace its key instead"}))
			return
		}
		var c Credentials
		if len(cur.Credentials) > 0 {
			if plain, err := h.svc.sealer.Open(cur.Credentials); err == nil {
				_ = json.Unmarshal(plain, &c)
			}
		}
		set := func(dst *string, v *string) {
			if t := trim(v); t != "" {
				*dst = t
			}
		}
		set(&c.ConsumerKey, in.ConsumerKey)
		set(&c.ConsumerSecret, in.ConsumerSecret)
		if trim(in.AccessToken) != "" {
			c.AccessToken, c.ClientID, c.ClientSecret = trim(in.AccessToken), "", ""
		}
		if trim(in.ClientID) != "" || trim(in.ClientSecret) != "" {
			c.AccessToken = ""
			set(&c.ClientID, in.ClientID)
			set(&c.ClientSecret, in.ClientSecret)
		}
		newURL = trim(cur.URL)
		if in.URL != nil {
			u, err := normaliseURL(cur.Platform, trim(in.URL), h.svc.allowPrivate)
			if err != nil {
				httpx.Fail(w, r, httpx.Invalid(map[string]string{"url": err.Error()}))
				return
			}
			newURL = u
		}
		ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
		err := h.svc.check(ctx, cur.Platform, newURL, c)
		cancel()
		if err != nil {
			httpx.Fail(w, r, sourceFail("url", err))
			return
		}
		plain, _ := json.Marshal(c)
		sealed = h.svc.sealer.Seal(plain)
		newHint = hint(c)
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Store, error) {
		before, err := h.loadOne(ctx, tx, p, id)
		if err != nil {
			return before, err
		}
		if before.Status == "disconnected" {
			return before, httpx.Conflict("disconnected", "this store is disconnected; connect it again")
		}
		post := before.PostToBooks
		if in.PostToBooks != nil {
			post = *in.PostToBooks
		}
		dep, inc := in.DepositAccountID, in.IncomeAccountID
		if dep == nil {
			dep = before.DepositAccountID
		}
		if inc == nil {
			inc = before.IncomeAccountID
		}
		dep, inc, err = h.svc.postingAccounts(ctx, tx, post, dep, inc)
		if err != nil {
			return before, err
		}
		var name *string
		if in.Name != nil {
			n := strings.TrimSpace(*in.Name)
			name = &n
		}
		_, err = tx.Exec(ctx, `UPDATE stores SET name = coalesce($2, name), status = coalesce($3, status), post_to_books = $4,
			deposit_account_id = $5, income_account_id = $6, link_customers = coalesce($7, link_customers), track_stock = coalesce($8, track_stock),
			credentials = coalesce($9, credentials), credential_hint = coalesce(nullif($10,''), credential_hint), url = coalesce(nullif($11,''), url),
			last_error = CASE WHEN $9::bytea IS NOT NULL THEN NULL ELSE last_error END WHERE id = $1`,
			id, name, in.Status, post, dep, inc, in.LinkCustomers, in.TrackStock, sealed, newHint, newURL)
		if database.IsUnique(err, "stores_name") {
			return before, httpx.Invalid(map[string]string{"name": "another store already has this name"})
		}
		if err != nil {
			return before, err
		}
		if before.Platform != "custom" {
			if in.Status != nil && *in.Status == "paused" {
				_, err = tx.Exec(ctx, `DELETE FROM store_sync_queue WHERE store_id = $1`, id)
			} else {
				_, err = tx.Exec(ctx, `INSERT INTO store_sync_queue (store_id, business_id, next_run_at) VALUES ($1,$2,now())
					ON CONFLICT (store_id) DO NOTHING`, id, p.BusinessID)
			}
			if err != nil {
				return before, err
			}
		}
		// Settings take effect at once on orders already here: switching posting on posts them.
		st, err := loadStore(ctx, tx, id)
		if err != nil {
			return before, err
		}
		if err := h.svc.apply(ctx, tx, st, &SyncRun{}); err != nil {
			return before, err
		}
		after, err := h.loadOne(ctx, tx, p, id)
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "store.update", "store", id.String(), before, after)
	})
}

func (h *Handler) disconnect(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, http.StatusNoContent, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		before, err := h.loadOne(ctx, tx, p, id)
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE stores SET status = 'disconnected', credentials = NULL, ingest_key_hash = NULL, post_to_books = false WHERE id = $1`, id); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM store_sync_queue WHERE store_id = $1`, id); err != nil {
			return nil, err
		}
		return nil, audit.Record(ctx, tx, "store.disconnect", "store", id.String(), before, nil)
	})
}

func (h *Handler) sync(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	p := authz.From(r.Context())
	ctx, cancel := context.WithTimeout(r.Context(), 110*time.Second)
	defer cancel()
	run, err := h.svc.Sync(ctx, p.BusinessID, id, "manual")
	httpx.Respond(w, r, 200, run, err)
}

func (h *Handler) rotateKey(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Connected, error) {
		before, err := h.loadOne(ctx, tx, p, id)
		if err != nil {
			return nil, err
		}
		if before.Platform != "custom" || before.Status == "disconnected" {
			return nil, httpx.Unprocessable("not_custom", "only a connected custom store has a push key")
		}
		k := "myb_" + crypto.Token(24)
		if _, err := tx.Exec(ctx, `UPDATE stores SET ingest_key_hash = $2, credential_hint = $3 WHERE id = $1`, id, crypto.Hash(k), "..."+k[len(k)-4:]); err != nil {
			return nil, err
		}
		st, err := h.loadOne(ctx, tx, p, id)
		if err != nil {
			return nil, err
		}
		return &Connected{Store: st, IngestKey: &k}, audit.Record(ctx, tx, "store.key_replaced", "store", id.String(), nil, nil)
	})
}

// ---------------------------------------------------------------------------------------------
// Scheduled syncs
// ---------------------------------------------------------------------------------------------

// Run syncs due stores every minute until ctx ends. Claiming a store moves its next run forward
// in the same statement, so two API instances never sync the same store at once.
func (s *Service) Run(ctx context.Context) {
	if s.every <= 0 {
		return
	}
	t := time.NewTicker(time.Minute)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			s.RunDue(ctx)
		}
	}
}

func (s *Service) RunDue(ctx context.Context) {
	type due struct{ store, biz uuid.UUID }
	var list []due
	err := s.db.Tx(ctx, database.Scope{}, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `UPDATE store_sync_queue q SET next_run_at = now() + make_interval(secs => $1)
			FROM (SELECT store_id FROM store_sync_queue WHERE next_run_at <= now() ORDER BY next_run_at LIMIT 10 FOR UPDATE SKIP LOCKED) d
			WHERE q.store_id = d.store_id RETURNING q.store_id, q.business_id`, s.every.Seconds())
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var d due
			if err := rows.Scan(&d.store, &d.biz); err != nil {
				return err
			}
			list = append(list, d)
		}
		return rows.Err()
	})
	if err != nil {
		if ctx.Err() == nil {
			slog.Error("store sync queue", "err", err)
		}
		return
	}
	for _, d := range list {
		c, cancel := context.WithTimeout(ctx, 5*time.Minute)
		var paused *httpx.Error
		if _, err := s.Sync(c, d.biz, d.store, "schedule"); err != nil && ctx.Err() == nil &&
			!(errors.As(err, &paused) && paused.Code == "membership_required") { // read-only business: paused, not failing
			slog.Warn("store sync", "store", d.store, "err", err)
		}
		cancel()
	}
}
