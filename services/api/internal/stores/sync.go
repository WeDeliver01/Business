package stores

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/wedeliver01/business-os/services/api/internal/billing"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

// SyncRun is the record of one pull or push.
type SyncRun struct {
	ID               uuid.UUID `json:"id" db:"id"`
	Trigger          string    `json:"trigger" db:"trigger"`
	Status           string    `json:"status" db:"status"`
	StartedAt        time.Time `json:"started_at" db:"started_at"`
	FinishedAt       time.Time `json:"finished_at" db:"finished_at"`
	OrdersReceived   int       `json:"orders_received" db:"orders_received"`
	OrdersNew        int       `json:"orders_new" db:"orders_new"`
	OrdersChanged    int       `json:"orders_changed" db:"orders_changed"`
	ProductsReceived int       `json:"products_received" db:"products_received"`
	EntriesPosted    int       `json:"entries_posted" db:"entries_posted"`
	Error            *string   `json:"error" db:"error"`
}

// storeRow is what the sync needs about a store, credentials included.
type storeRow struct {
	ID               uuid.UUID
	BusinessID       uuid.UUID
	Platform         string
	Name             string
	URL              *string
	Credentials      []byte
	Status           string
	SyncFrom         time.Time
	PostToBooks      bool
	DepositAccountID *uuid.UUID
	IncomeAccountID  *uuid.UUID
	LinkCustomers    bool
	TrackStock       bool
	OrdersCursor     *time.Time
	CreatedBy        uuid.UUID
}

func loadStore(ctx context.Context, tx pgx.Tx, id uuid.UUID) (*storeRow, error) {
	var s storeRow
	err := tx.QueryRow(ctx, `SELECT id, business_id, platform, name, url, credentials, status, sync_from, post_to_books, deposit_account_id,
		income_account_id, link_customers, track_stock, orders_cursor, created_by FROM stores WHERE id = $1`, id).Scan(
		&s.ID, &s.BusinessID, &s.Platform, &s.Name, &s.URL, &s.Credentials, &s.Status, &s.SyncFrom, &s.PostToBooks, &s.DepositAccountID,
		&s.IncomeAccountID, &s.LinkCustomers, &s.TrackStock, &s.OrdersCursor, &s.CreatedBy)
	if database.NotFound(err) {
		return nil, httpx.NotFound("store")
	}
	return &s, err
}

// source builds the platform client for a store, or nil for a custom store, which pushes.
func (s *Service) source(st *storeRow) (interface {
	fetch(ctx context.Context, since time.Time, products bool) (*Fetched, error)
}, error) {
	if st.Platform == "custom" {
		return nil, nil
	}
	if st.URL == nil || len(st.Credentials) == 0 {
		return nil, srcErr("the store has no address or key; reconnect it")
	}
	plain, err := s.sealer.Open(st.Credentials)
	if err != nil {
		return nil, srcErr("the saved key could not be read; enter it again in the store's settings")
	}
	var c Credentials
	if err := json.Unmarshal(plain, &c); err != nil {
		return nil, err
	}
	switch st.Platform {
	case "woocommerce":
		return &wooClient{http: s.http, base: *st.URL, creds: c}, nil
	case "shopify":
		return &shopifyClient{http: s.http, base: *st.URL, creds: c, tokens: s.tokens, key: st.ID.String()}, nil
	}
	return nil, fmt.Errorf("unknown platform %s", st.Platform)
}

// asOwner gives background work the identity of the member who connected the store, so journal
// entries, customers and stock movements carry a real author.
func asOwner(ctx context.Context, st *storeRow) context.Context {
	return authz.With(ctx, &authz.Principal{UserID: st.CreatedBy, BusinessID: st.BusinessID, Role: "owner"})
}

// Sync pulls a WooCommerce or Shopify store, or re-applies the settings to a custom store's
// orders, and records the run. The pull happens outside any transaction; saving and posting
// happen in one, so a failure leaves the books as they were.
func (s *Service) Sync(ctx context.Context, businessID, storeID uuid.UUID, trigger string) (*SyncRun, error) {
	scope := database.Scope{BusinessID: businessID}
	started := time.Now()
	var st *storeRow
	if err := s.db.Tx(ctx, scope, func(tx pgx.Tx) (err error) {
		// A read-only business records nothing new, so its stores are not read either.
		if ok, err := billing.BusinessHasAccess(ctx, tx); err != nil {
			return err
		} else if !ok {
			return billing.ErrMembershipRequired()
		}
		st, err = loadStore(ctx, tx, storeID)
		return err
	}); err != nil {
		return nil, err
	}
	if st.Status == "disconnected" {
		return nil, httpx.Conflict("disconnected", "this store is disconnected; connect it again to sync")
	}
	ctx = asOwner(ctx, st)
	var fetched *Fetched
	src, err := s.source(st)
	if err == nil && src != nil {
		since := st.SyncFrom
		if st.OrdersCursor != nil && st.OrdersCursor.After(since) {
			since = st.OrdersCursor.Add(-time.Minute) // overlap: the same change seen twice is harmless
		}
		fetched, err = src.fetch(ctx, since, true)
	}
	var run *SyncRun
	txErr := s.db.Tx(ctx, scope, func(tx pgx.Tx) error {
		if err != nil {
			run, err = s.recordRun(ctx, tx, st, trigger, started, &SyncRun{}, err)
			return err
		}
		res := &SyncRun{}
		if fetched != nil {
			if err := s.save(ctx, tx, st, fetched.Orders, res); err != nil {
				return err
			}
			if err := s.saveProducts(ctx, tx, st, fetched.Products, res); err != nil {
				return err
			}
			if fetched.Cursor != nil {
				if _, err := tx.Exec(ctx, `UPDATE stores SET orders_cursor = greatest(coalesce(orders_cursor, $2), $2) WHERE id = $1`, st.ID, *fetched.Cursor); err != nil {
					return err
				}
			}
		}
		if err := s.apply(ctx, tx, st, res); err != nil {
			return err
		}
		var rerr error
		run, rerr = s.recordRun(ctx, tx, st, trigger, started, res, nil)
		if rerr == nil && fetched != nil && fetched.More {
			_, rerr = tx.Exec(ctx, `UPDATE store_sync_queue SET next_run_at = now() WHERE store_id = $1`, st.ID)
		}
		return rerr
	})
	if txErr != nil {
		// Saving failed after a good pull: record that, outside the failed transaction.
		_ = s.db.Tx(ctx, scope, func(tx pgx.Tx) error {
			_, rerr := s.recordRun(ctx, tx, st, trigger, started, &SyncRun{}, txErr)
			return rerr
		})
		return nil, txErr
	}
	return run, nil
}

func (s *Service) recordRun(ctx context.Context, tx pgx.Tx, st *storeRow, trigger string, started time.Time, res *SyncRun, failure error) (*SyncRun, error) {
	status, msg := "ok", (*string)(nil)
	if failure != nil {
		status = "failed"
		var se *SourceError
		m := "the sync stopped on an internal error; it will be tried again"
		if errors.As(failure, &se) {
			m = se.Msg
		} else {
			slog.Error("store sync", "store", st.ID, "err", failure)
		}
		msg = &m
	}
	out, err := database.One[SyncRun](tx.Query(ctx, `INSERT INTO store_sync_runs (business_id, store_id, trigger, status, started_at, orders_received,
		orders_new, orders_changed, products_received, entries_posted, error) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
		RETURNING id, trigger, status, started_at, finished_at, orders_received, orders_new, orders_changed, products_received, entries_posted, error`,
		st.BusinessID, st.ID, trigger, status, started, res.OrdersReceived, res.OrdersNew, res.OrdersChanged, res.ProductsReceived, res.EntriesPosted, msg))
	if err != nil {
		return nil, err
	}
	if trigger != "push" {
		if _, err := tx.Exec(ctx, `UPDATE stores SET last_synced_at = CASE WHEN $2 THEN now() ELSE last_synced_at END, last_error = $3 WHERE id = $1`,
			st.ID, failure == nil, msg); err != nil {
			return nil, err
		}
	} else if _, err := tx.Exec(ctx, `UPDATE stores SET last_synced_at = now(), last_error = NULL WHERE id = $1`, st.ID); err != nil {
		return nil, err
	}
	return &out, nil
}

// sast is the business date of an instant. South Africa has one zone and no daylight saving.
var sast = time.FixedZone("SAST", 2*3600)

func dateOf(t time.Time) time.Time {
	l := t.In(sast)
	return time.Date(l.Year(), l.Month(), l.Day(), 0, 0, 0, 0, time.UTC)
}

// save upserts orders as the store reported them. An order placed before the store's start date
// is ignored. Lines are replaced only when the order changed.
func (s *Service) save(ctx context.Context, tx pgx.Tx, st *storeRow, orders []Order, res *SyncRun) error {
	for _, o := range orders {
		res.OrdersReceived++
		day := dateOf(o.PlacedAt)
		if day.Before(st.SyncFrom) {
			continue
		}
		currency := o.Currency
		if currency == "" {
			currency = "ZAR"
		}
		var id uuid.UUID
		var inserted bool
		err := tx.QueryRow(ctx, `INSERT INTO store_orders (business_id, store_id, external_id, number, placed_at, order_date, platform_status, state,
			currency, customer_name, customer_email, subtotal_cents, discount_cents, shipping_cents, tax_cents, total_cents, refunded_cents,
			item_count, external_updated_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,nullif($10,''),nullif(lower($11),''),$12,$13,$14,$15,$16,$17,$18,$19)
			ON CONFLICT (store_id, external_id) DO UPDATE SET number = EXCLUDED.number, platform_status = EXCLUDED.platform_status,
			  state = EXCLUDED.state, currency = EXCLUDED.currency, customer_name = EXCLUDED.customer_name, customer_email = EXCLUDED.customer_email,
			  subtotal_cents = EXCLUDED.subtotal_cents, discount_cents = EXCLUDED.discount_cents, shipping_cents = EXCLUDED.shipping_cents,
			  tax_cents = EXCLUDED.tax_cents, total_cents = EXCLUDED.total_cents, refunded_cents = EXCLUDED.refunded_cents,
			  item_count = EXCLUDED.item_count, external_updated_at = EXCLUDED.external_updated_at
			WHERE (store_orders.state, store_orders.platform_status, store_orders.total_cents, store_orders.refunded_cents, store_orders.tax_cents,
			       store_orders.customer_email, store_orders.customer_name, store_orders.item_count, store_orders.number)
			  IS DISTINCT FROM (EXCLUDED.state, EXCLUDED.platform_status, EXCLUDED.total_cents, EXCLUDED.refunded_cents, EXCLUDED.tax_cents,
			       EXCLUDED.customer_email, EXCLUDED.customer_name, EXCLUDED.item_count, EXCLUDED.number)
			RETURNING id, (xmax = 0)`,
			st.BusinessID, st.ID, o.ExternalID, o.Number, o.PlacedAt, day, o.PlatformStatus, o.State, currency, o.CustomerName, o.CustomerEmail,
			o.Subtotal, o.Discount, o.Shipping, o.Tax, o.Total, o.Refunded, itemCount(o.Lines), o.UpdatedAt).Scan(&id, &inserted)
		if database.NotFound(err) {
			continue // unchanged
		}
		if err != nil {
			return err
		}
		if inserted {
			res.OrdersNew++
		} else {
			res.OrdersChanged++
		}
		if _, err := tx.Exec(ctx, `DELETE FROM store_order_lines WHERE order_id = $1`, id); err != nil {
			return err
		}
		for i, l := range o.Lines {
			name := strings.TrimSpace(l.Name)
			if name == "" {
				name = "Item"
			}
			if _, err := tx.Exec(ctx, `INSERT INTO store_order_lines (business_id, order_id, line_no, name, sku, quantity, unit_price_cents, total_cents, product_id)
				VALUES ($1,$2,$3,$4,nullif($5,''),$6,$7,$8,(SELECT id FROM products WHERE sku = nullif($5,'') LIMIT 1))`,
				st.BusinessID, id, i+1, name, l.SKU, l.Quantity, l.UnitPrice, l.Total); err != nil {
				return err
			}
		}
	}
	return nil
}

func itemCount(lines []OrderLine) money.Qty {
	var n money.Qty
	for _, l := range lines {
		n += l.Quantity
	}
	return n
}

func (s *Service) saveProducts(ctx context.Context, tx pgx.Tx, st *storeRow, products []Product, res *SyncRun) error {
	for _, p := range products {
		res.ProductsReceived++
		if _, err := tx.Exec(ctx, `INSERT INTO store_products (business_id, store_id, external_id, name, sku, price_cents, stock_quantity, status, product_id, updated_at)
			VALUES ($1,$2,$3,$4,nullif($5,''),$6,$7,nullif($8,''),(SELECT id FROM products WHERE sku = nullif($5,'') LIMIT 1), now())
			ON CONFLICT (store_id, external_id) DO UPDATE SET name = EXCLUDED.name, sku = EXCLUDED.sku, price_cents = EXCLUDED.price_cents,
			  stock_quantity = EXCLUDED.stock_quantity, status = EXCLUDED.status, product_id = EXCLUDED.product_id, updated_at = now()`,
			st.BusinessID, st.ID, p.ExternalID, p.Name, p.SKU, p.Price, p.Stock, p.Status); err != nil {
			return err
		}
	}
	return nil
}

// apply carries out the store's settings on orders not yet handled: link buyers to customers,
// post paid orders and later refunds to the books, and issue sold stock. Each step is idempotent,
// so it can run after every pull and push, and after a setting is switched on.
func (s *Service) apply(ctx context.Context, tx pgx.Tx, st *storeRow, res *SyncRun) error {
	if st.Status != "active" {
		return nil
	}
	if st.LinkCustomers {
		if err := s.linkCustomers(ctx, tx, st); err != nil {
			return err
		}
	}
	if st.PostToBooks {
		n, err := s.post(ctx, tx, st)
		if err != nil {
			return err
		}
		res.EntriesPosted += n
	}
	if st.TrackStock {
		if err := s.issueStock(ctx, tx, st); err != nil {
			return err
		}
	}
	return nil
}

// linkCustomers finds each buyer among the customers by email, and adds them when not found.
func (s *Service) linkCustomers(ctx context.Context, tx pgx.Tx, st *storeRow) error {
	rows, err := tx.Query(ctx, `SELECT DISTINCT ON (customer_email) customer_email, coalesce(customer_name, ''), number
		FROM store_orders WHERE store_id = $1 AND customer_id IS NULL AND customer_email IS NOT NULL ORDER BY customer_email, placed_at`, st.ID)
	if err != nil {
		return err
	}
	type buyer struct{ email, name, number string }
	var buyers []buyer
	for rows.Next() {
		var b buyer
		if err := rows.Scan(&b.email, &b.name, &b.number); err != nil {
			rows.Close()
			return err
		}
		buyers = append(buyers, b)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	p := authz.From(ctx)
	for _, b := range buyers {
		var cid uuid.UUID
		err := tx.QueryRow(ctx, `SELECT id FROM customers WHERE lower(trim(email)) = $1 ORDER BY is_active DESC, created_at LIMIT 1`, b.email).Scan(&cid)
		if database.NotFound(err) {
			name := b.name
			if name == "" {
				name = b.email
			}
			err = tx.QueryRow(ctx, `INSERT INTO customers (business_id, name, email, payment_terms_days, source, notes, created_by)
				VALUES ($1,$2,$3,0,$4,$5,$6) RETURNING id`, st.BusinessID, name, b.email, "Online store: "+st.Name,
				"Added from "+st.Name+" order "+b.number, p.UserID).Scan(&cid)
		}
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE store_orders SET customer_id = $3 WHERE store_id = $1 AND customer_email = $2 AND customer_id IS NULL`, st.ID, b.email, cid); err != nil {
			return err
		}
	}
	return nil
}

type postable struct {
	ID          uuid.UUID
	Number      string
	OrderDate   time.Time
	State       string
	Currency    string
	CustomerID  *uuid.UUID
	Tax         int64
	Total       int64
	Refunded    int64
	SaleEntryID *uuid.UUID
	RefundDone  int64
	UpdatedAt   *time.Time
}

// post records paid orders as sales and later refunds as their reversal, each order in its own
// savepoint: an order that cannot be posted (a closed period, say) gets a note and the rest go on.
func (s *Service) post(ctx context.Context, tx pgx.Tx, st *storeRow) (int, error) {
	rows, err := tx.Query(ctx, `SELECT id, number, order_date, state, currency, customer_id, tax_cents, total_cents, refunded_cents,
		sale_entry_id, refund_posted_cents, external_updated_at FROM store_orders
		WHERE store_id = $1 AND order_date >= $2
		  AND ((sale_entry_id IS NULL AND state IN ('paid','partially_refunded','refunded'))
		    OR (sale_entry_id IS NOT NULL AND (refunded_cents > refund_posted_cents OR (state = 'cancelled' AND refund_posted_cents < total_cents))))
		ORDER BY placed_at`, st.ID, st.SyncFrom)
	if err != nil {
		return 0, err
	}
	var list []postable
	for rows.Next() {
		var o postable
		if err := rows.Scan(&o.ID, &o.Number, &o.OrderDate, &o.State, &o.Currency, &o.CustomerID, &o.Tax, &o.Total, &o.Refunded,
			&o.SaleEntryID, &o.RefundDone, &o.UpdatedAt); err != nil {
			rows.Close()
			return 0, err
		}
		list = append(list, o)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return 0, err
	}
	if len(list) == 0 {
		return 0, nil
	}
	var vat bool
	if err := tx.QueryRow(ctx, `SELECT vat_registered FROM businesses WHERE id = app_business_id()`).Scan(&vat); err != nil {
		return 0, err
	}
	var bankLedger uuid.UUID
	if err := tx.QueryRow(ctx, `SELECT ledger_account_id FROM bank_accounts WHERE id = $1`, st.DepositAccountID).Scan(&bankLedger); err != nil {
		return 0, err
	}
	var stdRate, noRate uuid.UUID
	var stdBP int64
	if err := tx.QueryRow(ctx, `SELECT (SELECT id FROM tax_rates WHERE code = 'STD'), (SELECT rate_bp FROM tax_rates WHERE code = 'STD'),
		(SELECT id FROM tax_rates WHERE code = 'NONE')`).Scan(&stdRate, &stdBP, &noRate); err != nil {
		return 0, err
	}
	vatAcct, err := s.ledger.SystemAccount(ctx, tx, ledger.KeyVATOutput)
	if err != nil {
		return 0, err
	}
	posted := 0
	for _, o := range list {
		if !strings.EqualFold(o.Currency, "ZAR") {
			if _, err := tx.Exec(ctx, `UPDATE store_orders SET post_note = $2 WHERE id = $1`, o.ID,
				"Not posted: the order is in "+strings.ToUpper(o.Currency)+" and the books are kept in rand"); err != nil {
				return posted, err
			}
			continue
		}
		sp, err := tx.Begin(ctx)
		if err != nil {
			return posted, err
		}
		n, note, perr := s.postOne(ctx, sp, st, o, vat, bankLedger, vatAcct, stdRate, stdBP, noRate)
		if perr != nil {
			if rerr := sp.Rollback(ctx); rerr != nil {
				return posted, rerr
			}
			var he *httpx.Error
			if !errors.As(perr, &he) {
				return posted, perr
			}
			note = "Not posted: " + he.Message
		} else if err := sp.Commit(ctx); err != nil {
			return posted, err
		}
		posted += n
		if _, err := tx.Exec(ctx, `UPDATE store_orders SET post_note = nullif($2,'') WHERE id = $1`, o.ID, note); err != nil {
			return posted, err
		}
	}
	return posted, nil
}

func (s *Service) postOne(ctx context.Context, tx pgx.Tx, st *storeRow, o postable, vat bool, bankLedger, vatAcct, stdRate uuid.UUID, stdBP int64, noRate uuid.UUID) (int, string, error) {
	posted := 0
	// VAT: a VAT-registered business uses the tax the store charged; when the store charged none,
	// the order total is taken to include VAT at the standard rate, as for any income recorded here.
	rate, tax := noRate, int64(0)
	if vat {
		rate, tax = stdRate, o.Tax
		if tax == 0 {
			tax = money.TaxFromInclusive(o.Total, stdBP)
		}
	}
	desc := st.Name + " order " + o.Number
	if o.SaleEntryID == nil {
		if o.State == "refunded" && o.Refunded >= o.Total {
			return 0, "Not posted: refunded in full before it was recorded", nil
		}
		if o.Total <= 0 {
			return 0, "Not posted: the order total is zero", nil
		}
		e, err := s.ledger.Post(ctx, tx, ledger.EntryInput{Date: o.OrderDate, Description: "Store sale: " + desc,
			SourceType: "store_sale", SourceID: &o.ID, IdempotencyKey: "store_sale:" + o.ID.String(), Lines: []ledger.LineInput{
				{AccountID: bankLedger, Debit: o.Total, Description: desc},
				{AccountID: *st.IncomeAccountID, Credit: o.Total - tax, Description: desc, TaxRateID: &rate, CustomerID: o.CustomerID},
				{AccountID: vatAcct, Credit: tax, Description: "VAT", TaxRateID: &rate},
			}})
		if err != nil {
			return 0, "", err
		}
		if _, err := tx.Exec(ctx, `UPDATE store_orders SET sale_entry_id = $2 WHERE id = $1`, o.ID, e.ID); err != nil {
			return 0, "", err
		}
		o.SaleEntryID = &e.ID
		posted++
	}
	refunded := o.Refunded
	if o.State == "cancelled" {
		refunded = o.Total
	}
	if refunded > o.Total {
		refunded = o.Total
	}
	if d := refunded - o.RefundDone; d > 0 {
		dTax := money.MulDiv(d, tax, o.Total)
		day := web.Today()
		if o.UpdatedAt != nil {
			day = dateOf(*o.UpdatedAt)
		}
		if day.Before(o.OrderDate) {
			day = o.OrderDate
		}
		_, err := s.ledger.Post(ctx, tx, ledger.EntryInput{Date: day, Description: "Store refund: " + desc,
			SourceType: "store_refund", SourceID: &o.ID, IdempotencyKey: fmt.Sprintf("store_refund:%s:%d", o.ID, refunded), Lines: []ledger.LineInput{
				{AccountID: bankLedger, Credit: d, Description: "Refund: " + desc},
				{AccountID: *st.IncomeAccountID, Debit: d - dTax, Description: "Refund: " + desc, TaxRateID: &rate, CustomerID: o.CustomerID},
				{AccountID: vatAcct, Debit: dTax, Description: "VAT", TaxRateID: &rate},
			}})
		if err != nil {
			return posted, "", err
		}
		if _, err := tx.Exec(ctx, `UPDATE store_orders SET refund_posted_cents = $2 WHERE id = $1`, o.ID, refunded); err != nil {
			return posted, "", err
		}
		posted++
	}
	return posted, "", nil
}

// issueStock records each paid order's lines as stock issued, for lines whose SKU matches a
// product that tracks stock. Refunds do not return stock: whether goods came back is recorded by
// hand in inventory.
func (s *Service) issueStock(ctx context.Context, tx pgx.Tx, st *storeRow) error {
	p := authz.From(ctx)
	rows, err := tx.Query(ctx, `SELECT l.product_id, l.quantity, o.number, o.placed_at
		FROM store_order_lines l JOIN store_orders o ON o.id = l.order_id JOIN products pr ON pr.id = l.product_id
		WHERE o.store_id = $1 AND NOT o.stock_issued AND o.state IN ('paid','partially_refunded') AND o.order_date >= $2
		  AND pr.track_stock AND l.quantity > 0`, st.ID, st.SyncFrom)
	if err != nil {
		return err
	}
	type move struct {
		product uuid.UUID
		qty     money.Qty
		number  string
		at      time.Time
	}
	var moves []move
	for rows.Next() {
		var m move
		if err := rows.Scan(&m.product, &m.qty, &m.number, &m.at); err != nil {
			rows.Close()
			return err
		}
		moves = append(moves, m)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, m := range moves {
		if _, err := tx.Exec(ctx, `INSERT INTO stock_movements (business_id, product_id, kind, quantity, reason, occurred_at, created_by)
			VALUES ($1,$2,'issue',$3,$4,$5,$6)`, st.BusinessID, m.product, -m.qty, "Sold on "+st.Name+", order "+m.number, m.at, p.UserID); err != nil {
			return err
		}
	}
	_, err = tx.Exec(ctx, `UPDATE store_orders SET stock_issued = true
		WHERE store_id = $1 AND NOT stock_issued AND state IN ('paid','partially_refunded') AND order_date >= $2`, st.ID, st.SyncFrom)
	return err
}
