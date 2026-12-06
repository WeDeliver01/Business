package tests

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/stores"
	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

type storeOut struct {
	ID              string  `json:"id"`
	Status          string  `json:"status"`
	PostToBooks     bool    `json:"post_to_books"`
	IncomeAccountID *string `json:"income_account_id"`
	SalesMonth      int64   `json:"sales_month_cents"`
	OrdersMonth     int64   `json:"orders_month"`
	Awaiting        int64   `json:"awaiting_payment"`
	LastError       *string `json:"last_error"`
	IngestKey       *string `json:"ingest_key"`
	IngestURL       *string `json:"ingest_url"`
}

type runOut struct {
	Status   string  `json:"status"`
	New      int     `json:"orders_new"`
	Changed  int     `json:"orders_changed"`
	Products int     `json:"products_received"`
	Posted   int     `json:"entries_posted"`
	Error    *string `json:"error"`
}

type orderOut struct {
	ID         string  `json:"id"`
	Number     string  `json:"number"`
	State      string  `json:"state"`
	CustomerID *string `json:"customer_id"`
	SaleEntry  *string `json:"sale_entry_id"`
	PostNote   *string `json:"post_note"`
	Total      int64   `json:"total_cents"`
	Refunded   int64   `json:"refunded_cents"`
}

func storeOrders(t *testing.T, c *testkit.Client, id string) map[string]orderOut {
	t.Helper()
	var l struct{ Data []orderOut }
	c.Must(200, "GET", c.B("/stores/"+id+"/orders"), nil, &l)
	m := map[string]orderOut{}
	for _, o := range l.Data {
		m[o.Number] = o
	}
	return m
}

func bankBalance(t *testing.T, c *testkit.Client, bankID string) int64 {
	t.Helper()
	s := money(t, c)
	for _, a := range s.Accounts {
		if a.ID == bankID {
			return a.BalanceCents
		}
	}
	t.Fatalf("bank %s not on the money page", bankID)
	return 0
}

// fakeWoo is a WooCommerce REST API with a key, a set of orders that can change, and products.
type fakeWoo struct {
	mu     sync.Mutex
	orders []map[string]any
	calls  int
}

func (f *fakeWoo) handler(t *testing.T) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.calls++
		user, pass, ok := r.BasicAuth()
		if !ok || user != "ck_good" || pass != "cs_good" {
			w.WriteHeader(401)
			_, _ = w.Write([]byte(`{"code":"woocommerce_rest_cannot_view","message":"Sorry, you cannot list resources."}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/shop/wp-json/wc/v3/orders":
			if r.URL.Query().Get("modified_after") == "" || r.URL.Query().Get("orderby") != "modified" {
				t.Errorf("orders asked without a modified_after cursor: %s", r.URL.RawQuery)
			}
			w.Header().Set("X-WP-TotalPages", "1")
			if r.URL.Query().Get("page") != "1" {
				_, _ = w.Write([]byte(`[]`))
				return
			}
			_ = json.NewEncoder(w).Encode(f.orders)
		case "/shop/wp-json/wc/v3/products":
			w.Header().Set("X-WP-TotalPages", "1")
			_, _ = w.Write([]byte(`[{"id":11,"name":"Rooibos tin","sku":"RB-1","price":"500.00","status":"publish","manage_stock":true,"stock_quantity":12},
				{"id":12,"name":"Gift card","sku":"","price":"250","status":"publish","manage_stock":false,"stock_quantity":null}]`))
		default:
			w.WriteHeader(404)
		}
	})
}

func wooOrder(id int, status string, placed time.Time, total, tax string, paid bool, email string, refunds ...string) map[string]any {
	o := map[string]any{"id": id, "number": fmt.Sprint(id), "status": status, "currency": "ZAR",
		"date_created_gmt": placed.UTC().Format("2006-01-02T15:04:05"), "date_modified_gmt": time.Now().UTC().Format("2006-01-02T15:04:05"),
		"discount_total": "0.00", "shipping_total": "0.00", "total_tax": tax, "total": total,
		"billing":    map[string]any{"first_name": "Lerato", "last_name": "Dube", "email": email},
		"line_items": []map[string]any{{"name": "Rooibos tin", "sku": "RB-1", "quantity": 2, "price": 500, "subtotal": "1000.00", "total": "1000.00"}},
		"refunds":    []map[string]any{}}
	if paid {
		o["date_paid_gmt"] = placed.UTC().Format("2006-01-02T15:04:05")
	} else {
		o["date_paid_gmt"] = nil
	}
	for _, r := range refunds {
		o["refunds"] = append(o["refunds"].([]map[string]any), map[string]any{"total": r})
	}
	return o
}

// A WooCommerce store is read with its key: paid orders post to the books once, with VAT, into
// the chosen bank account; refunds reverse their share; buyers become customers; nothing is
// posted twice however often the store is read.
func TestWooCommerceStoreSync(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Fynbos Tea", true)
	today := time.Now().UTC().Format("2006-01-02")
	var bank struct{ ID string }
	c.Must(201, "POST", c.B("/bank-accounts"), map[string]any{"name": "Business cheque", "account_type": "current", "opening_balance_cents": 0, "opening_balance_date": today}, &bank)

	now := time.Now().Add(-time.Minute)
	woo := &fakeWoo{orders: []map[string]any{
		wooOrder(101, "processing", now, "1150.00", "150.00", true, "lerato@example.co.za"),
		wooOrder(102, "pending", now, "2300.00", "300.00", false, "sam@example.co.za"),
		wooOrder(103, "completed", now, "2300.00", "300.00", true, "Lerato@example.co.za", "-230.00"),
		wooOrder(90, "completed", now.AddDate(0, 0, -90), "999.00", "0.00", true, "old@example.co.za"),
	}}
	srv := httptest.NewServer(woo.handler(t))
	defer srv.Close()

	connect := map[string]any{"platform": "woocommerce", "name": "Fynbos online", "url": srv.URL + "/shop/", "consumer_key": "ck_good", "consumer_secret": "cs_bad",
		"post_to_books": true, "deposit_account_id": bank.ID, "sync_from": time.Now().AddDate(0, 0, -30).Format("2006-01-02")}
	var bad struct {
		Error struct {
			Fields map[string]string `json:"fields"`
		} `json:"error"`
	}
	c.Must(422, "POST", c.B("/stores"), connect, &bad)
	if !strings.Contains(bad.Error.Fields["url"], "refused the key") {
		t.Fatalf("a wrong secret should be reported on the form: %+v", bad)
	}
	connect["consumer_secret"] = "cs_good"
	var st storeOut
	c.Must(201, "POST", c.B("/stores"), connect, &st)
	if st.IncomeAccountID == nil || st.IngestKey != nil {
		t.Fatalf("posting should default an income source and a WooCommerce store has no push key: %+v", st)
	}

	var run runOut
	c.Must(200, "POST", c.B("/stores/"+st.ID+"/sync"), nil, &run)
	if run.Status != "ok" || run.New != 3 || run.Products != 2 || run.Posted != 3 {
		t.Fatalf("first sync: %+v", run) // 101 sale, 103 sale and its refund; 102 waits for payment; 90 is before the start date
	}
	orders := storeOrders(t, c, st.ID)
	if orders["101"].State != "paid" || orders["102"].State != "pending" || orders["103"].State != "partially_refunded" || orders["103"].Refunded != 23000 {
		t.Fatalf("order states: %+v", orders)
	}
	if _, ok := orders["90"]; ok {
		t.Fatal("an order before the start date was kept")
	}
	if orders["101"].CustomerID == nil || orders["103"].CustomerID == nil || *orders["101"].CustomerID != *orders["103"].CustomerID {
		t.Fatalf("the same buyer (email in any case) should be one customer: %+v", orders)
	}
	if got := bankBalance(t, c, bank.ID); got != 115000+230000-23000 {
		t.Fatalf("bank after sales and refund: %d", got)
	}
	s := money(t, c)
	earned := int64(0)
	for _, x := range s.Sources {
		if x.Name == "Online store sales" {
			earned = x.MonthCents
		}
	}
	if earned != 100000+200000-20000 {
		t.Fatalf("earned excludes VAT and nets the refund: %d", earned)
	}

	// Reading again changes nothing; a payment arriving later posts that order only.
	c.Must(200, "POST", c.B("/stores/"+st.ID+"/sync"), nil, &run)
	if run.New != 0 || run.Changed != 0 || run.Posted != 0 {
		t.Fatalf("second sync should be a no-op: %+v", run)
	}
	woo.mu.Lock()
	woo.orders[1] = wooOrder(102, "processing", now, "2300.00", "300.00", true, "sam@example.co.za")
	woo.mu.Unlock()
	c.Must(200, "POST", c.B("/stores/"+st.ID+"/sync"), nil, &run)
	if run.Changed != 1 || run.Posted != 1 {
		t.Fatalf("payment received: %+v", run)
	}
	var detail struct {
		Entries []struct {
			SourceType string `json:"source_type"`
		} `json:"entries"`
		Lines []struct {
			SKU *string `json:"sku"`
		} `json:"lines"`
	}
	c.Must(200, "GET", c.B("/store-orders/"+orders["103"].ID), nil, &detail)
	if len(detail.Entries) != 2 || detail.Entries[0].SourceType != "store_sale" || detail.Entries[1].SourceType != "store_refund" || len(detail.Lines) != 1 {
		t.Fatalf("order 103 detail: %+v", detail)
	}

	// The buyer's customer record shows the orders.
	var tl struct {
		Data []struct {
			Kind string `json:"kind"`
		} `json:"data"`
	}
	c.Must(200, "GET", c.B("/customers/"+*orders["101"].CustomerID+"/timeline"), nil, &tl)
	n := 0
	for _, i := range tl.Data {
		if i.Kind == "store:order" {
			n++
		}
	}
	if n != 2 {
		t.Fatalf("customer timeline should list both store orders: %+v", tl.Data)
	}

	// The scheduler picks up a due store and records the run as scheduled.
	if _, err := env.DB.Pool.Exec(t.Context(), `UPDATE store_sync_queue SET next_run_at = now() - interval '1 minute'`); err != nil {
		t.Fatal(err)
	}
	sh, err := stores.NewHandler(env.DB, ledger.NewService(), env.Config)
	if err != nil {
		t.Fatal(err)
	}
	sh.Service().RunDue(t.Context())
	var runs struct {
		Data []struct {
			Trigger string `json:"trigger"`
			Status  string `json:"status"`
		} `json:"data"`
	}
	c.Must(200, "GET", c.B("/stores/"+st.ID+"/runs"), nil, &runs)
	if len(runs.Data) == 0 || runs.Data[0].Trigger != "schedule" || runs.Data[0].Status != "ok" {
		t.Fatalf("scheduled run: %+v", runs.Data)
	}
	var next time.Time
	if err := env.DB.Pool.QueryRow(t.Context(), `SELECT next_run_at FROM store_sync_queue`).Scan(&next); err != nil || !next.After(time.Now().Add(-time.Second)) {
		t.Fatalf("claiming a store moves its next run forward: %s %v", next, err)
	}

	// Pausing stops scheduled reads; disconnecting forgets the key but keeps orders and entries.
	c.Must(200, "PATCH", c.B("/stores/"+st.ID), map[string]any{"status": "paused"}, &st)
	c.Must(204, "DELETE", c.B("/stores/"+st.ID), nil, nil)
	c.Must(409, "POST", c.B("/stores/"+st.ID+"/sync"), nil, nil)
	if len(storeOrders(t, c, st.ID)) != 3 {
		t.Fatal("disconnecting must keep the orders")
	}
	var creds int
	if err := env.DB.Pool.QueryRow(t.Context(), `SELECT count(*) FROM store_sync_queue`).Scan(&creds); err != nil || creds != 0 {
		t.Fatalf("queue should be empty after disconnect: %d %v", creds, err)
	}
}

// A Shopify store connected with a Dev Dashboard app: the client ID and secret are exchanged for
// a token, orders are read through GraphQL, and posting switched on later posts what is there.
func TestShopifyStoreSync(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Karoo Leather", true)
	today := time.Now().UTC().Format("2006-01-02")
	var bank struct{ ID string }
	c.Must(201, "POST", c.B("/bank-accounts"), map[string]any{"name": "Cheque", "account_type": "current", "opening_balance_cents": 0, "opening_balance_date": today}, &bank)

	var tokens, queries int
	placed := time.Now().Add(-time.Minute).UTC().Format(time.RFC3339)
	order := func(id, name, status, currency, total, tax, refunded string) map[string]any {
		m := func(a string) map[string]any {
			return map[string]any{"shopMoney": map[string]any{"amount": a, "currencyCode": currency}}
		}
		return map[string]any{"id": "gid://shopify/Order/" + id, "name": "#" + name, "createdAt": placed, "updatedAt": placed, "cancelledAt": nil,
			"displayFinancialStatus": status, "currencyCode": currency, "email": "buyer" + id + "@example.com",
			"customer": map[string]any{"firstName": "Buyer", "lastName": id}, "totalPriceSet": m(total), "subtotalPriceSet": m(total),
			"totalTaxSet": m(tax), "totalDiscountsSet": m("0.0"), "totalShippingPriceSet": m("0.0"), "totalRefundedSet": m(refunded),
			"lineItems": map[string]any{"nodes": []map[string]any{{"title": "Wallet", "sku": "W-1", "quantity": 1,
				"originalUnitPriceSet": m(total), "discountedTotalSet": m(total)}}}}
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/admin/oauth/access_token":
			_ = r.ParseForm()
			if r.Form.Get("grant_type") != "client_credentials" || r.Form.Get("client_id") != "cid" || r.Form.Get("client_secret") != "csecret" {
				w.WriteHeader(400)
				_, _ = w.Write([]byte(`{"error":"invalid_client","error_description":"Client credentials are invalid"}`))
				return
			}
			tokens++
			_, _ = w.Write([]byte(`{"access_token":"shpat_exchanged","scope":"read_orders,read_products","expires_in":86399}`))
		case "/admin/api/2025-10/graphql.json":
			if r.Header.Get("X-Shopify-Access-Token") != "shpat_exchanged" {
				w.WriteHeader(401)
				return
			}
			queries++
			body, _ := io.ReadAll(r.Body)
			var q struct{ Query string }
			_ = json.Unmarshal(body, &q)
			if strings.Contains(q.Query, "products(") {
				_, _ = w.Write([]byte(`{"data":{"products":{"pageInfo":{"hasNextPage":false,"endCursor":null},"nodes":[{"id":"gid://shopify/Product/1","title":"Wallet","status":"ACTIVE",
					"variants":{"nodes":[{"id":"gid://shopify/ProductVariant/7","title":"Default Title","sku":"W-1","price":"500.00","inventoryQuantity":4}]}}]}}}`))
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"data": map[string]any{"orders": map[string]any{
				"pageInfo": map[string]any{"hasNextPage": false, "endCursor": nil},
				"nodes": []map[string]any{order("1", "1001", "PAID", "ZAR", "575.0", "75.0", "0.0"),
					order("2", "1002", "REFUNDED", "ZAR", "200.0", "0.0", "200.0"),
					order("3", "1003", "PAID", "USD", "40.0", "0.0", "0.0")}}}})
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()

	var st storeOut
	c.Must(422, "POST", c.B("/stores"), map[string]any{"platform": "shopify", "name": "Karoo", "url": srv.URL, "client_id": "cid", "client_secret": "nope"}, nil)
	c.Must(201, "POST", c.B("/stores"), map[string]any{"platform": "shopify", "name": "Karoo", "url": srv.URL, "client_id": "cid", "client_secret": "csecret",
		"link_customers": false}, &st)
	var run runOut
	c.Must(200, "POST", c.B("/stores/"+st.ID+"/sync"), nil, &run)
	if run.Status != "ok" || run.New != 3 || run.Products != 1 || run.Posted != 0 {
		t.Fatalf("sync without posting: %+v", run)
	}
	if tokens != 2 { // one for the connect check (a new store key), one cached for the sync's two queries
		t.Fatalf("token exchanges: %d", tokens)
	}
	orders := storeOrders(t, c, st.ID)
	if orders["1001"].State != "paid" || orders["1002"].State != "refunded" || orders["1001"].CustomerID != nil {
		t.Fatalf("shopify orders: %+v", orders)
	}

	// Switching posting on posts what is already here: the rand sale; not the order refunded
	// before it was recorded, nor the dollar order.
	c.Must(200, "PATCH", c.B("/stores/"+st.ID), map[string]any{"post_to_books": true}, &st)
	orders = storeOrders(t, c, st.ID)
	if orders["1001"].SaleEntry == nil || orders["1002"].SaleEntry != nil || orders["1003"].SaleEntry != nil {
		t.Fatalf("posting after the fact: %+v", orders)
	}
	if orders["1003"].PostNote == nil || !strings.Contains(*orders["1003"].PostNote, "USD") {
		t.Fatalf("the dollar order should say why it was not posted: %+v", orders["1003"])
	}
	if got := bankBalance(t, c, bank.ID); got != 57500 {
		t.Fatalf("bank after posting: %d", got)
	}
	if st.SalesMonth != 57500+0 {
		t.Fatalf("sales this month count rand orders net of refunds: %d", st.SalesMonth)
	}
}

// A custom-built store pushes orders with its key: bad orders are reported and skipped, good ones
// are saved, a repeat push updates rather than duplicates, and stock is issued for sold SKUs.
func TestCustomStorePush(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Bakkie Bakes", false)
	today := time.Now().UTC().Format("2006-01-02")
	var bank struct{ ID string }
	c.Must(201, "POST", c.B("/bank-accounts"), map[string]any{"name": "Cheque", "account_type": "current", "opening_balance_cents": 0, "opening_balance_date": today}, &bank)
	var prod struct{ ID string }
	c.Must(201, "POST", c.B("/products"), map[string]any{"name": "Koeksister box", "sku": "KB-6", "kind": "product", "sale_price_cents": 9000}, &prod)
	c.Must(200, "PATCH", c.B("/stock/"+prod.ID+"/settings"), map[string]any{"track_stock": true}, nil)
	c.Must(201, "POST", c.B("/stock-movements"), map[string]any{"product_id": prod.ID, "kind": "opening", "quantity": "20"}, nil)

	var st storeOut
	c.Must(201, "POST", c.B("/stores"), map[string]any{"platform": "custom", "name": "bakkiebakes.co.za", "post_to_books": true, "track_stock": true}, &st)
	if st.IngestKey == nil || !strings.HasPrefix(*st.IngestKey, "myb_") || st.IngestURL == nil || !strings.Contains(*st.IngestURL, c.Biz) {
		t.Fatalf("a custom store gets a push key and URL once: %+v", st)
	}
	push := func(key string, body any) (int, map[string]any) {
		b, _ := json.Marshal(body)
		req, _ := http.NewRequest("POST", env.Server.URL+"/api/v1/businesses/"+c.Biz+"/stores/"+st.ID+"/ingest/orders", bytes.NewReader(b))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+key)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out map[string]any
		_ = json.NewDecoder(res.Body).Decode(&out)
		return res.StatusCode, out
	}
	created := time.Now().Add(-time.Minute).Format(time.RFC3339)
	good := map[string]any{"id": "A-1", "number": "1001", "created_at": created, "status": "paid", "total": 270, "tax": 0,
		"customer": map[string]any{"name": "Thabo M", "email": "thabo@example.co.za"},
		"items":    []map[string]any{{"name": "Koeksister box", "sku": "KB-6", "quantity": 3, "unit_price": "90.00", "total": "270.00"}}}
	badOrder := map[string]any{"id": "A-2", "created_at": created, "status": "shipped", "total": "10"}

	if code, _ := push("myb_wrong", map[string]any{"orders": []any{good}}); code != 401 {
		t.Fatalf("a wrong key must be refused: %d", code)
	}
	code, out := push(*st.IngestKey, map[string]any{"orders": []any{good, badOrder}})
	if code != 200 || out["saved"].(float64) != 1 || out["new"].(float64) != 1 || out["entries_posted"].(float64) != 1 || len(out["problems"].([]any)) != 1 {
		t.Fatalf("push: %d %+v", code, out)
	}
	code, out = push(*st.IngestKey, map[string]any{"orders": []any{good}})
	if code != 200 || out["new"].(float64) != 0 || out["changed"].(float64) != 0 || out["entries_posted"].(float64) != 0 {
		t.Fatalf("repeat push must not duplicate: %d %+v", code, out)
	}
	if got := bankBalance(t, c, bank.ID); got != 27000 {
		t.Fatalf("bank after a pushed sale (not VAT registered): %d", got)
	}
	var item struct {
		OnHand string `json:"on_hand"`
	}
	c.Must(200, "GET", c.B("/stock/"+prod.ID), nil, &item)
	if item.OnHand != "17" {
		t.Fatalf("three boxes sold should leave 17: %s", item.OnHand)
	}

	// The order is refunded later: a refund entry, and stock is left to be counted by hand.
	good["status"], good["refunded"] = "refunded", 270
	code, out = push(*st.IngestKey, map[string]any{"orders": []any{good}})
	if code != 200 || out["changed"].(float64) != 1 || out["entries_posted"].(float64) != 1 {
		t.Fatalf("refund push: %d %+v", code, out)
	}
	if got := bankBalance(t, c, bank.ID); got != 0 {
		t.Fatalf("bank after refund: %d", got)
	}

	// Replacing the key retires the old one. Another business cannot see the store.
	var rotated storeOut
	c.Must(200, "POST", c.B("/stores/"+st.ID+"/key"), nil, &rotated)
	if code, _ := push(*st.IngestKey, map[string]any{"orders": []any{good}}); code != 401 {
		t.Fatalf("the old key must stop working: %d", code)
	}
	if code, _ := push(*rotated.IngestKey, map[string]any{"orders": []any{}}); code != 200 {
		t.Fatalf("the new key works: %d", code)
	}
	other := env.Signup("Someone Else", false)
	other.Must(404, "GET", other.B("/stores/"+st.ID), nil, nil)
	var list struct{ Data []storeOut }
	other.Must(200, "GET", other.B("/stores"), nil, &list)
	if len(list.Data) != 0 {
		t.Fatal("another business sees the store")
	}
	// A viewer sees stores but cannot connect one.
	viewer := env.Invite(c, "Vee Viewer", "viewer")
	viewer.Must(200, "GET", viewer.B("/stores"), nil, nil)
	viewer.Must(403, "POST", viewer.B("/stores"), map[string]any{"platform": "custom", "name": "Nope"}, nil)
}
