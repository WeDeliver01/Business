package stores

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
)

// Order is a store order in one shape, whichever platform it came from. Amounts are cents in the
// order's currency, as the store reported them.
type Order struct {
	ExternalID     string
	Number         string
	PlacedAt       time.Time
	UpdatedAt      *time.Time
	PlatformStatus string
	State          string // pending, paid, partially_refunded, refunded, cancelled
	Currency       string
	CustomerName   string
	CustomerEmail  string
	Subtotal       int64
	Discount       int64
	Shipping       int64
	Tax            int64
	Total          int64
	Refunded       int64
	Lines          []OrderLine
}

type OrderLine struct {
	Name      string
	SKU       string
	Quantity  money.Qty
	UnitPrice int64
	Total     int64
}

type Product struct {
	ExternalID string
	Name       string
	SKU        string
	Price      *int64
	Stock      *money.Qty
	Status     string
}

// Fetched is what one pull returned. Cursor is the latest change time seen, where the next pull
// starts; More says the page limit stopped the pull before the store ran out of changes.
type Fetched struct {
	Orders   []Order
	Products []Product
	Cursor   *time.Time
	More     bool
}

// Credentials are sealed at rest and never returned by the API.
type Credentials struct {
	ConsumerKey    string `json:"consumer_key,omitempty"`    // WooCommerce
	ConsumerSecret string `json:"consumer_secret,omitempty"` // WooCommerce
	AccessToken    string `json:"access_token,omitempty"`    // Shopify: Admin API token of an app made in the store admin
	ClientID       string `json:"client_id,omitempty"`       // Shopify: Dev Dashboard app, client credentials grant
	ClientSecret   string `json:"client_secret,omitempty"`
}

// SourceError is a failure the owner can act on: a wrong key, a wrong address, a store that is
// down. Its message is shown on the store page as it is.
type SourceError struct{ Msg string }

func (e *SourceError) Error() string { return e.Msg }

func srcErr(format string, a ...any) error { return &SourceError{Msg: fmt.Sprintf(format, a...)} }

// ---------------------------------------------------------------------------------------------
// HTTP: store URLs are typed in by owners, so the client refuses private, loopback and link-local
// addresses at connect time (after DNS, so a public name pointing inward is refused too).
// ---------------------------------------------------------------------------------------------

var errPrivate = errors.New("address is not on the public internet")

var cgnat = &net.IPNet{IP: net.IPv4(100, 64, 0, 0), Mask: net.CIDRMask(10, 32)}

func publicIP(ip net.IP) bool {
	return !(ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() ||
		ip.IsInterfaceLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() || cgnat.Contains(ip) || ip.To4() != nil && ip.To4()[0] == 0)
}

func newHTTPClient(allowPrivate bool) *http.Client {
	dialer := &net.Dialer{Timeout: 10 * time.Second, Control: func(_, address string, _ syscall.RawConn) error {
		if allowPrivate {
			return nil
		}
		host, _, err := net.SplitHostPort(address)
		if err != nil {
			return err
		}
		if ip := net.ParseIP(host); ip == nil || !publicIP(ip) {
			return errPrivate
		}
		return nil
	}}
	tr := &http.Transport{Proxy: nil, DialContext: dialer.DialContext, TLSHandshakeTimeout: 10 * time.Second,
		ResponseHeaderTimeout: 45 * time.Second, MaxIdleConnsPerHost: 2, IdleConnTimeout: 60 * time.Second}
	return &http.Client{Transport: tr, Timeout: 90 * time.Second, CheckRedirect: func(req *http.Request, via []*http.Request) error {
		if len(via) >= 3 {
			return errors.New("too many redirects")
		}
		if !allowPrivate && req.URL.Scheme != "https" {
			return errors.New("redirected away from https")
		}
		return nil
	}}
}

func netErr(err error) error {
	if errors.Is(err, errPrivate) {
		return srcErr("the store address points to a private network; use the store's public address")
	}
	var dnsErr *net.DNSError
	if errors.As(err, &dnsErr) {
		return srcErr("the store address could not be found (%s); check the spelling", dnsErr.Name)
	}
	return srcErr("could not reach the store: %s", strings.TrimPrefix(err.Error(), "Get "))
}

// readBody reads at most 20 MB, so a misbehaving store cannot exhaust memory.
func readBody(res *http.Response) ([]byte, error) {
	defer res.Body.Close()
	return io.ReadAll(io.LimitReader(res.Body, 20<<20))
}

// ---------------------------------------------------------------------------------------------
// Amounts
// ---------------------------------------------------------------------------------------------

var amountRe = regexp.MustCompile(`^-?\d+(\.\d+)?$`)

// cents parses a decimal amount as the store APIs send it ("1234.5", "-5.00", "10"). More than two
// decimals round half away from zero. Anything else is an error, never a guess.
func cents(s string) (int64, error) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, nil
	}
	if !amountRe.MatchString(s) {
		return 0, fmt.Errorf("%q is not an amount", s)
	}
	r, ok := new(big.Rat).SetString(s)
	if !ok {
		return 0, fmt.Errorf("%q is not an amount", s)
	}
	r.Mul(r, big.NewRat(100, 1))
	num, den := r.Num(), r.Denom()
	q, m := new(big.Int).QuoRem(num, den, new(big.Int))
	if new(big.Int).Mul(new(big.Int).Abs(m), big.NewInt(2)).Cmp(den) >= 0 {
		if num.Sign() < 0 {
			q.Sub(q, big.NewInt(1))
		} else {
			q.Add(q, big.NewInt(1))
		}
	}
	if !q.IsInt64() {
		return 0, fmt.Errorf("%q is too large", s)
	}
	return q.Int64(), nil
}

// amounts parses several fields at once and reports the first bad one.
type amounts struct{ err error }

func (a *amounts) c(field, s string) int64 {
	if a.err != nil {
		return 0
	}
	v, err := cents(s)
	if err != nil {
		a.err = fmt.Errorf("%s: %w", field, err)
	}
	return v
}

func qty(s string) money.Qty {
	q, err := money.ParseQty(s)
	if err != nil {
		f, ferr := strconv.ParseFloat(s, 64)
		if ferr != nil {
			return 0
		}
		q, _ = money.ParseQty(strconv.FormatFloat(f, 'f', 4, 64))
	}
	return q
}

// ---------------------------------------------------------------------------------------------
// WooCommerce REST API v3: /wp-json/wc/v3, consumer key and secret over HTTPS.
// ---------------------------------------------------------------------------------------------

const (
	wooPageSize = 100
	wooMaxPages = 30 // 3 000 orders per pull; the cursor picks up the rest on the next one
)

type wooClient struct {
	http  *http.Client
	base  string
	creds Credentials
	query bool // send the key in the query string; some hosts strip the Authorization header
}

func (c *wooClient) get(ctx context.Context, path string, q url.Values) ([]byte, http.Header, error) {
	for attempt := 0; attempt < 2; attempt++ {
		qq := url.Values{}
		for k, v := range q {
			qq[k] = v
		}
		if c.query {
			qq.Set("consumer_key", c.creds.ConsumerKey)
			qq.Set("consumer_secret", c.creds.ConsumerSecret)
		}
		req, err := http.NewRequestWithContext(ctx, "GET", c.base+"/wp-json/wc/v3"+path+"?"+qq.Encode(), nil)
		if err != nil {
			return nil, nil, err
		}
		req.Header.Set("Accept", "application/json")
		req.Header.Set("User-Agent", "MindYourBusiness-StoreSync/1.0")
		if !c.query {
			req.SetBasicAuth(c.creds.ConsumerKey, c.creds.ConsumerSecret)
		}
		res, err := c.http.Do(req)
		if err != nil {
			return nil, nil, netErr(err)
		}
		body, err := readBody(res)
		if err != nil {
			return nil, nil, netErr(err)
		}
		switch {
		case res.StatusCode == 401 && !c.query && strings.HasPrefix(c.base, "https://"):
			c.query = true
			continue
		case res.StatusCode == 401 || res.StatusCode == 403:
			return nil, nil, srcErr("WooCommerce refused the key: check the consumer key and secret, and that the key has Read access")
		case res.StatusCode == 404:
			return nil, nil, srcErr("the WooCommerce API was not found at %s: check the store address and that WordPress permalinks are not set to Plain", c.base)
		case res.StatusCode >= 300:
			return nil, nil, srcErr("the store answered %d: %s", res.StatusCode, snippet(body))
		}
		if !json.Valid(body) {
			return nil, nil, srcErr("the store did not answer with WooCommerce data: check the store address")
		}
		return body, res.Header, nil
	}
	return nil, nil, srcErr("WooCommerce refused the key")
}

func snippet(b []byte) string {
	s := strings.TrimSpace(string(b))
	var m struct {
		Message string `json:"message"`
		Errors  any    `json:"errors"`
	}
	if json.Unmarshal(b, &m) == nil && m.Message != "" {
		s = m.Message
	} else if m.Errors != nil {
		e, _ := json.Marshal(m.Errors)
		s = string(e)
	}
	if len(s) > 200 {
		s = s[:200] + "..."
	}
	return s
}

type wooOrder struct {
	ID              int64   `json:"id"`
	Number          string  `json:"number"`
	Status          string  `json:"status"`
	Currency        string  `json:"currency"`
	DateCreatedGMT  string  `json:"date_created_gmt"`
	DateModifiedGMT string  `json:"date_modified_gmt"`
	DatePaidGMT     *string `json:"date_paid_gmt"`
	DiscountTotal   string  `json:"discount_total"`
	ShippingTotal   string  `json:"shipping_total"`
	TotalTax        string  `json:"total_tax"`
	Total           string  `json:"total"`
	Billing         struct {
		FirstName string `json:"first_name"`
		LastName  string `json:"last_name"`
		Company   string `json:"company"`
		Email     string `json:"email"`
	} `json:"billing"`
	LineItems []struct {
		Name     string      `json:"name"`
		SKU      string      `json:"sku"`
		Quantity json.Number `json:"quantity"`
		Price    json.Number `json:"price"`
		Subtotal string      `json:"subtotal"`
		Total    string      `json:"total"`
	} `json:"line_items"`
	Refunds []struct {
		Total string `json:"total"`
	} `json:"refunds"`
}

func wooTime(s string) (time.Time, error) {
	if s == "" {
		return time.Time{}, errors.New("missing date")
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.UTC(), nil
	}
	return time.ParseInLocation("2006-01-02T15:04:05", s, time.UTC)
}

func (o wooOrder) normalise() (Order, error) {
	placed, err := wooTime(o.DateCreatedGMT)
	if err != nil {
		return Order{}, fmt.Errorf("order %d: %w", o.ID, err)
	}
	var a amounts
	out := Order{ExternalID: strconv.FormatInt(o.ID, 10), Number: o.Number, PlacedAt: placed, PlatformStatus: o.Status,
		Currency: strings.ToUpper(o.Currency), CustomerEmail: strings.TrimSpace(o.Billing.Email),
		Discount: a.c("discount_total", o.DiscountTotal), Shipping: a.c("shipping_total", o.ShippingTotal),
		Tax: a.c("total_tax", o.TotalTax), Total: a.c("total", o.Total)}
	if out.Number == "" {
		out.Number = out.ExternalID
	}
	if t, err := wooTime(o.DateModifiedGMT); err == nil {
		out.UpdatedAt = &t
	}
	out.CustomerName = strings.TrimSpace(o.Billing.FirstName + " " + o.Billing.LastName)
	if out.CustomerName == "" {
		out.CustomerName = strings.TrimSpace(o.Billing.Company)
	}
	for i, l := range o.LineItems {
		sub := a.c(fmt.Sprintf("line_items[%d].subtotal", i), l.Subtotal)
		out.Subtotal += sub
		out.Lines = append(out.Lines, OrderLine{Name: l.Name, SKU: strings.TrimSpace(l.SKU), Quantity: qty(l.Quantity.String()),
			UnitPrice: a.c(fmt.Sprintf("line_items[%d].price", i), l.Price.String()), Total: a.c(fmt.Sprintf("line_items[%d].total", i), l.Total)})
	}
	for i, r := range o.Refunds {
		out.Refunded -= a.c(fmt.Sprintf("refunds[%d].total", i), r.Total) // WooCommerce lists refunds as negative amounts
	}
	if a.err != nil {
		return Order{}, fmt.Errorf("order %d: %w", o.ID, a.err)
	}
	paid := o.DatePaidGMT != nil && *o.DatePaidGMT != ""
	switch o.Status {
	case "processing", "completed":
		paid = true
	case "cancelled", "failed", "trash":
		out.State = "cancelled"
	case "refunded":
		out.State = "refunded"
		if out.Refunded == 0 {
			out.Refunded = out.Total
		}
	}
	if out.State == "" {
		out.State = refundState(paid, out.Refunded, out.Total)
	}
	return out, nil
}

// refundState is the state of an order that is not cancelled: paid, partly or fully refunded, or
// still waiting for payment.
func refundState(paid bool, refunded, total int64) string {
	switch {
	case !paid:
		return "pending"
	case refunded > 0 && refunded >= total:
		return "refunded"
	case refunded > 0:
		return "partially_refunded"
	default:
		return "paid"
	}
}

func (c *wooClient) fetch(ctx context.Context, since time.Time, products bool) (*Fetched, error) {
	out := &Fetched{}
	for page := 1; page <= wooMaxPages; page++ {
		q := url.Values{"per_page": {strconv.Itoa(wooPageSize)}, "page": {strconv.Itoa(page)}, "orderby": {"modified"}, "order": {"asc"},
			"modified_after": {since.UTC().Format("2006-01-02T15:04:05")}, "dates_are_gmt": {"true"}}
		body, hdr, err := c.get(ctx, "/orders", q)
		if err != nil {
			return nil, err
		}
		var raw []wooOrder
		if err := json.Unmarshal(body, &raw); err != nil {
			return nil, srcErr("the store sent orders in a form this app does not understand: %s", err.Error())
		}
		for _, r := range raw {
			o, err := r.normalise()
			if err != nil {
				return nil, srcErr("the store sent an order this app could not read: %s", err.Error())
			}
			out.Orders = append(out.Orders, o)
			if o.UpdatedAt != nil && (out.Cursor == nil || o.UpdatedAt.After(*out.Cursor)) {
				t := *o.UpdatedAt
				out.Cursor = &t
			}
		}
		pages, _ := strconv.Atoi(hdr.Get("X-WP-TotalPages"))
		if len(raw) < wooPageSize || (pages > 0 && page >= pages) {
			break
		}
		if page == wooMaxPages {
			out.More = true
		}
	}
	if products {
		for page := 1; page <= wooMaxPages; page++ {
			body, hdr, err := c.get(ctx, "/products", url.Values{"per_page": {strconv.Itoa(wooPageSize)}, "page": {strconv.Itoa(page)}})
			if err != nil {
				return nil, err
			}
			var raw []struct {
				ID            int64       `json:"id"`
				Name          string      `json:"name"`
				SKU           string      `json:"sku"`
				Price         string      `json:"price"`
				Status        string      `json:"status"`
				ManageStock   bool        `json:"manage_stock"`
				StockQuantity json.Number `json:"stock_quantity"`
			}
			if err := json.Unmarshal(body, &raw); err != nil {
				return nil, srcErr("the store sent products in a form this app does not understand: %s", err.Error())
			}
			for _, r := range raw {
				p := Product{ExternalID: strconv.FormatInt(r.ID, 10), Name: r.Name, SKU: strings.TrimSpace(r.SKU), Status: r.Status}
				if v, err := cents(r.Price); err == nil && strings.TrimSpace(r.Price) != "" {
					p.Price = &v
				}
				if r.ManageStock && r.StockQuantity.String() != "" {
					q := qty(r.StockQuantity.String())
					p.Stock = &q
				}
				out.Products = append(out.Products, p)
			}
			pages, _ := strconv.Atoi(hdr.Get("X-WP-TotalPages"))
			if len(raw) < wooPageSize || (pages > 0 && page >= pages) {
				break
			}
		}
	}
	return out, nil
}

// ---------------------------------------------------------------------------------------------
// Shopify GraphQL Admin API. Two ways in: the Admin API access token of an app made in the store
// admin (shpat_...), or the client ID and secret of a Dev Dashboard app, exchanged for a token
// with the client credentials grant. Exchanged tokens last about a day and are cached in memory.
// ---------------------------------------------------------------------------------------------

const (
	shopifyAPIVersion = "2025-10"
	shopifyMaxPages   = 60 // 20 orders a page: 1 200 orders per pull
)

type shopifyClient struct {
	http   *http.Client
	base   string
	creds  Credentials
	tokens *tokenCache
	key    string
}

type tokenCache struct {
	mu sync.Mutex
	m  map[string]cachedToken
}

type cachedToken struct {
	token   string
	expires time.Time
}

func (c *shopifyClient) token(ctx context.Context) (string, error) {
	if c.creds.AccessToken != "" {
		return c.creds.AccessToken, nil
	}
	c.tokens.mu.Lock()
	t, ok := c.tokens.m[c.key]
	c.tokens.mu.Unlock()
	if ok && time.Now().Before(t.expires) {
		return t.token, nil
	}
	form := url.Values{"grant_type": {"client_credentials"}, "client_id": {c.creds.ClientID}, "client_secret": {c.creds.ClientSecret}}
	req, err := http.NewRequestWithContext(ctx, "POST", c.base+"/admin/oauth/access_token", strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("Accept", "application/json")
	res, err := c.http.Do(req)
	if err != nil {
		return "", netErr(err)
	}
	body, err := readBody(res)
	if err != nil {
		return "", netErr(err)
	}
	var tok struct {
		AccessToken string `json:"access_token"`
		ExpiresIn   int64  `json:"expires_in"`
		Error       string `json:"error"`
		ErrorDesc   string `json:"error_description"`
	}
	_ = json.Unmarshal(body, &tok)
	if res.StatusCode >= 300 || tok.AccessToken == "" {
		msg := tok.ErrorDesc
		if msg == "" {
			msg = tok.Error
		}
		if msg == "" {
			msg = snippet(body)
		}
		return "", srcErr("Shopify refused the client ID and secret: %s. The app must be installed on this store and belong to the same Shopify organisation", msg)
	}
	life := time.Duration(tok.ExpiresIn) * time.Second
	if life <= 0 {
		life = 23 * time.Hour
	}
	c.tokens.mu.Lock()
	c.tokens.m[c.key] = cachedToken{token: tok.AccessToken, expires: time.Now().Add(life - 10*time.Minute)}
	c.tokens.mu.Unlock()
	return tok.AccessToken, nil
}

func (c *shopifyClient) graphql(ctx context.Context, query string, vars map[string]any, out any) error {
	payload, _ := json.Marshal(map[string]any{"query": query, "variables": vars})
	for attempt := 0; ; attempt++ {
		tok, err := c.token(ctx)
		if err != nil {
			return err
		}
		req, err := http.NewRequestWithContext(ctx, "POST", c.base+"/admin/api/"+shopifyAPIVersion+"/graphql.json", bytes.NewReader(payload))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-Shopify-Access-Token", tok)
		res, err := c.http.Do(req)
		if err != nil {
			return netErr(err)
		}
		body, err := readBody(res)
		if err != nil {
			return netErr(err)
		}
		switch {
		case res.StatusCode == 401 || res.StatusCode == 403:
			return srcErr("Shopify refused the access token: check it, and that the app has the read_orders and read_products scopes")
		case res.StatusCode == 404:
			return srcErr("no Shopify store answered at %s: use the store's myshopify.com address", c.base)
		case res.StatusCode == 429 && attempt < 3:
			time.Sleep(time.Duration(attempt+1) * 2 * time.Second)
			continue
		case res.StatusCode >= 300:
			return srcErr("Shopify answered %d: %s", res.StatusCode, snippet(body))
		}
		var env struct {
			Data   json.RawMessage `json:"data"`
			Errors []struct {
				Message    string `json:"message"`
				Extensions struct {
					Code string `json:"code"`
				} `json:"extensions"`
			} `json:"errors"`
		}
		if err := json.Unmarshal(body, &env); err != nil {
			return srcErr("Shopify sent an answer this app could not read")
		}
		if len(env.Errors) > 0 {
			if env.Errors[0].Extensions.Code == "THROTTLED" && attempt < 3 {
				time.Sleep(time.Duration(attempt+1) * 2 * time.Second)
				continue
			}
			msg := env.Errors[0].Message
			if env.Errors[0].Extensions.Code == "ACCESS_DENIED" || strings.Contains(strings.ToLower(msg), "access denied") {
				return srcErr("Shopify denied access: give the app the read_orders and read_products scopes (and read_all_orders for orders older than 60 days)")
			}
			return srcErr("Shopify: %s", msg)
		}
		return json.Unmarshal(env.Data, out)
	}
}

type money2 struct {
	ShopMoney struct {
		Amount       string `json:"amount"`
		CurrencyCode string `json:"currencyCode"`
	} `json:"shopMoney"`
}

const shopifyOrdersQuery = `query Orders($first: Int!, $after: String, $q: String) {
  orders(first: $first, after: $after, query: $q, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name createdAt updatedAt cancelledAt displayFinancialStatus currencyCode email
      customer { firstName lastName }
      totalPriceSet { shopMoney { amount currencyCode } }
      subtotalPriceSet { shopMoney { amount } }
      totalTaxSet { shopMoney { amount } }
      totalDiscountsSet { shopMoney { amount } }
      totalShippingPriceSet { shopMoney { amount } }
      totalRefundedSet { shopMoney { amount } }
      lineItems(first: 30) { nodes { title sku quantity originalUnitPriceSet { shopMoney { amount } } discountedTotalSet { shopMoney { amount } } } }
    }
  }
}`

const shopifyProductsQuery = `query Products($first: Int!, $after: String) {
  products(first: $first, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { id title status variants(first: 20) { nodes { id title sku price inventoryQuantity } } }
  }
}`

type shopifyOrder struct {
	ID                     string  `json:"id"`
	Name                   string  `json:"name"`
	CreatedAt              string  `json:"createdAt"`
	UpdatedAt              string  `json:"updatedAt"`
	CancelledAt            *string `json:"cancelledAt"`
	DisplayFinancialStatus string  `json:"displayFinancialStatus"`
	CurrencyCode           string  `json:"currencyCode"`
	Email                  *string `json:"email"`
	Customer               *struct {
		FirstName *string `json:"firstName"`
		LastName  *string `json:"lastName"`
	} `json:"customer"`
	TotalPriceSet         money2 `json:"totalPriceSet"`
	SubtotalPriceSet      money2 `json:"subtotalPriceSet"`
	TotalTaxSet           money2 `json:"totalTaxSet"`
	TotalDiscountsSet     money2 `json:"totalDiscountsSet"`
	TotalShippingPriceSet money2 `json:"totalShippingPriceSet"`
	TotalRefundedSet      money2 `json:"totalRefundedSet"`
	LineItems             struct {
		Nodes []struct {
			Title                string  `json:"title"`
			SKU                  *string `json:"sku"`
			Quantity             int64   `json:"quantity"`
			OriginalUnitPriceSet money2  `json:"originalUnitPriceSet"`
			DiscountedTotalSet   money2  `json:"discountedTotalSet"`
		} `json:"nodes"`
	} `json:"lineItems"`
}

func gidTail(gid string) string {
	if i := strings.LastIndex(gid, "/"); i >= 0 {
		return gid[i+1:]
	}
	return gid
}

func str(p *string) string {
	if p == nil {
		return ""
	}
	return strings.TrimSpace(*p)
}

func (o shopifyOrder) normalise() (Order, error) {
	placed, err := time.Parse(time.RFC3339, o.CreatedAt)
	if err != nil {
		return Order{}, fmt.Errorf("order %s: bad createdAt", o.Name)
	}
	var a amounts
	out := Order{ExternalID: gidTail(o.ID), Number: strings.TrimPrefix(o.Name, "#"), PlacedAt: placed.UTC(),
		PlatformStatus: strings.ToLower(o.DisplayFinancialStatus), Currency: strings.ToUpper(o.CurrencyCode), CustomerEmail: str(o.Email),
		Total: a.c("totalPrice", o.TotalPriceSet.ShopMoney.Amount), Subtotal: a.c("subtotalPrice", o.SubtotalPriceSet.ShopMoney.Amount),
		Tax: a.c("totalTax", o.TotalTaxSet.ShopMoney.Amount), Discount: a.c("totalDiscounts", o.TotalDiscountsSet.ShopMoney.Amount),
		Shipping: a.c("totalShippingPrice", o.TotalShippingPriceSet.ShopMoney.Amount), Refunded: a.c("totalRefunded", o.TotalRefundedSet.ShopMoney.Amount)}
	if out.Currency == "" {
		out.Currency = strings.ToUpper(o.TotalPriceSet.ShopMoney.CurrencyCode)
	}
	if t, err := time.Parse(time.RFC3339, o.UpdatedAt); err == nil {
		t = t.UTC()
		out.UpdatedAt = &t
	}
	if o.Customer != nil {
		out.CustomerName = strings.TrimSpace(str(o.Customer.FirstName) + " " + str(o.Customer.LastName))
	}
	for i, l := range o.LineItems.Nodes {
		out.Lines = append(out.Lines, OrderLine{Name: l.Title, SKU: str(l.SKU), Quantity: money.QtyFromInt(l.Quantity),
			UnitPrice: a.c(fmt.Sprintf("lineItems[%d].originalUnitPrice", i), l.OriginalUnitPriceSet.ShopMoney.Amount),
			Total:     a.c(fmt.Sprintf("lineItems[%d].discountedTotal", i), l.DiscountedTotalSet.ShopMoney.Amount)})
	}
	if a.err != nil {
		return Order{}, fmt.Errorf("order %s: %w", o.Name, a.err)
	}
	cancelled := o.CancelledAt != nil && *o.CancelledAt != ""
	switch o.DisplayFinancialStatus {
	case "PAID":
		out.State = refundState(true, out.Refunded, out.Total)
	case "PARTIALLY_REFUNDED":
		out.State = "partially_refunded"
	case "REFUNDED":
		out.State = "refunded"
		if out.Refunded == 0 {
			out.Refunded = out.Total
		}
	case "VOIDED", "EXPIRED":
		out.State = "cancelled"
	default: // PENDING, AUTHORIZED, PARTIALLY_PAID
		out.State = "pending"
	}
	if cancelled && (out.State == "pending" || out.State == "paid") {
		out.State = "cancelled"
	}
	return out, nil
}

func (c *shopifyClient) fetch(ctx context.Context, since time.Time, products bool) (*Fetched, error) {
	out := &Fetched{}
	var after *string
	q := "updated_at:>='" + since.UTC().Format(time.RFC3339) + "'"
	for page := 1; page <= shopifyMaxPages; page++ {
		var data struct {
			Orders struct {
				PageInfo struct {
					HasNextPage bool    `json:"hasNextPage"`
					EndCursor   *string `json:"endCursor"`
				} `json:"pageInfo"`
				Nodes []shopifyOrder `json:"nodes"`
			} `json:"orders"`
		}
		if err := c.graphql(ctx, shopifyOrdersQuery, map[string]any{"first": 20, "after": after, "q": q}, &data); err != nil {
			return nil, err
		}
		for _, r := range data.Orders.Nodes {
			o, err := r.normalise()
			if err != nil {
				return nil, srcErr("Shopify sent an order this app could not read: %s", err.Error())
			}
			out.Orders = append(out.Orders, o)
			if o.UpdatedAt != nil && (out.Cursor == nil || o.UpdatedAt.After(*out.Cursor)) {
				t := *o.UpdatedAt
				out.Cursor = &t
			}
		}
		if !data.Orders.PageInfo.HasNextPage {
			break
		}
		if page == shopifyMaxPages {
			out.More = true
		}
		after = data.Orders.PageInfo.EndCursor
	}
	if products {
		after = nil
		for page := 1; page <= shopifyMaxPages; page++ {
			var data struct {
				Products struct {
					PageInfo struct {
						HasNextPage bool    `json:"hasNextPage"`
						EndCursor   *string `json:"endCursor"`
					} `json:"pageInfo"`
					Nodes []struct {
						ID       string `json:"id"`
						Title    string `json:"title"`
						Status   string `json:"status"`
						Variants struct {
							Nodes []struct {
								ID                string  `json:"id"`
								Title             string  `json:"title"`
								SKU               *string `json:"sku"`
								Price             string  `json:"price"`
								InventoryQuantity *int64  `json:"inventoryQuantity"`
							} `json:"nodes"`
						} `json:"variants"`
					} `json:"nodes"`
				} `json:"products"`
			}
			if err := c.graphql(ctx, shopifyProductsQuery, map[string]any{"first": 25, "after": after}, &data); err != nil {
				return nil, err
			}
			for _, p := range data.Products.Nodes {
				for _, v := range p.Variants.Nodes {
					name := p.Title
					if v.Title != "" && v.Title != "Default Title" {
						name += " - " + v.Title
					}
					pr := Product{ExternalID: gidTail(v.ID), Name: name, SKU: str(v.SKU), Status: strings.ToLower(p.Status)}
					if c, err := cents(v.Price); err == nil && v.Price != "" {
						pr.Price = &c
					}
					if v.InventoryQuantity != nil {
						q := money.QtyFromInt(*v.InventoryQuantity)
						pr.Stock = &q
					}
					out.Products = append(out.Products, pr)
				}
			}
			if !data.Products.PageInfo.HasNextPage {
				break
			}
			after = data.Products.PageInfo.EndCursor
		}
	}
	return out, nil
}

// ---------------------------------------------------------------------------------------------
// Store addresses
// ---------------------------------------------------------------------------------------------

var shopLabel = regexp.MustCompile(`^[a-z0-9][a-z0-9-]*$`)

// normaliseURL turns what an owner typed into the base the client calls, or explains what is
// wrong. WooCommerce keeps any path (WordPress can live in a folder); Shopify needs the
// myshopify.com address because custom domains do not serve the Admin API.
func normaliseURL(platform, raw string, allowPrivate bool) (string, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return "", errors.New("is required")
	}
	if platform == "shopify" && !strings.Contains(raw, "://") {
		host := strings.ToLower(strings.TrimSuffix(strings.SplitN(raw, "/", 2)[0], "."))
		if !strings.Contains(host, ".") {
			host += ".myshopify.com"
		}
		raw = "https://" + host
	}
	if !strings.Contains(raw, "://") {
		raw = "https://" + raw
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" {
		return "", errors.New("is not a web address")
	}
	if u.User != nil {
		return "", errors.New("must not contain a user name or password")
	}
	if u.Scheme != "https" && !(allowPrivate && u.Scheme == "http") {
		return "", errors.New("must start with https://")
	}
	host := strings.ToLower(u.Hostname())
	if platform == "shopify" {
		if allowPrivate && (host == "127.0.0.1" || host == "localhost") {
			return u.Scheme + "://" + u.Host, nil
		}
		label, ok := strings.CutSuffix(host, ".myshopify.com")
		if !ok || !shopLabel.MatchString(label) {
			return "", errors.New("must be the store's myshopify.com address, such as your-store.myshopify.com (Settings, Domains in Shopify)")
		}
		return "https://" + host, nil
	}
	path := strings.TrimRight(u.Path, "/")
	path = strings.TrimSuffix(path, "/wp-admin")
	path = strings.TrimSuffix(path, "/wp-json/wc/v3")
	return u.Scheme + "://" + u.Host + path, nil
}
