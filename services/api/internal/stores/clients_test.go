package stores

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestCents(t *testing.T) {
	for in, want := range map[string]int64{"1234.5": 123450, "-5.00": -500, "10": 1000, "0.005": 1, "-0.005": -1, "19.994": 1999, "": 0, "149.95": 14995} {
		got, err := cents(in)
		if err != nil || got != want {
			t.Errorf("cents(%q) = %d, %v; want %d", in, got, err, want)
		}
	}
	for _, in := range []string{"1,234.50", "R10", "1e3", "abc", "1.2.3"} {
		if _, err := cents(in); err == nil {
			t.Errorf("cents(%q) should fail rather than guess", in)
		}
	}
}

func TestNormaliseURL(t *testing.T) {
	ok := []struct{ platform, in, want string }{
		{"woocommerce", "shop.example.co.za", "https://shop.example.co.za"},
		{"woocommerce", "https://example.co.za/store/wp-admin/", "https://example.co.za/store"},
		{"woocommerce", "https://example.co.za/wp-json/wc/v3", "https://example.co.za"},
		{"shopify", "karoo-leather", "https://karoo-leather.myshopify.com"},
		{"shopify", "Karoo-Leather.myshopify.com/admin", "https://karoo-leather.myshopify.com"},
		{"shopify", "https://karoo-leather.myshopify.com/", "https://karoo-leather.myshopify.com"},
	}
	for _, c := range ok {
		got, err := normaliseURL(c.platform, c.in, false)
		if err != nil || got != c.want {
			t.Errorf("normaliseURL(%s, %q) = %q, %v; want %q", c.platform, c.in, got, err, c.want)
		}
	}
	bad := []struct{ platform, in string }{
		{"woocommerce", "http://shop.example.co.za"},
		{"woocommerce", "https://user:pass@example.co.za"},
		{"shopify", "www.karooleather.co.za"},
		{"shopify", "http://127.0.0.1:8080"},
		{"woocommerce", ""},
	}
	for _, c := range bad {
		if got, err := normaliseURL(c.platform, c.in, false); err == nil {
			t.Errorf("normaliseURL(%s, %q) = %q; want an error", c.platform, c.in, got)
		}
	}
}

// Store addresses are typed in by owners, so in production the client must not reach the
// server's own network, even through a public name or a redirect.
func TestPrivateAddressesRefused(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("[]")) }))
	defer srv.Close()
	c := &wooClient{http: newHTTPClient(false), base: srv.URL, creds: Credentials{ConsumerKey: "k", ConsumerSecret: "s"}}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_, err := c.fetch(ctx, time.Now(), false)
	var se *SourceError
	if !errors.As(err, &se) || !strings.Contains(se.Msg, "private network") {
		t.Fatalf("a loopback address must be refused: %v", err)
	}
	allowed := &wooClient{http: newHTTPClient(true), base: srv.URL, creds: Credentials{ConsumerKey: "k", ConsumerSecret: "s"}}
	if _, err := allowed.fetch(ctx, time.Now(), false); err != nil {
		t.Fatalf("with private hosts allowed (tests only) the same call works: %v", err)
	}
}

func TestWooStates(t *testing.T) {
	paid := "2026-12-01T10:00:00"
	cases := []struct {
		status string
		paid   *string
		refund string
		want   string
	}{
		{"processing", nil, "", "paid"},
		{"completed", &paid, "-10.00", "partially_refunded"},
		{"on-hold", nil, "", "pending"},
		{"refunded", &paid, "", "refunded"},
		{"cancelled", nil, "", "cancelled"},
		{"custom-shipped", &paid, "", "paid"},
	}
	for _, c := range cases {
		o := wooOrder{ID: 1, Status: c.status, DatePaidGMT: c.paid, DateCreatedGMT: "2026-12-01T09:00:00", Total: "100.00", Currency: "zar"}
		if c.refund != "" {
			o.Refunds = append(o.Refunds, struct {
				Total string `json:"total"`
			}{c.refund})
		}
		n, err := o.normalise()
		if err != nil || n.State != c.want {
			t.Errorf("%s: state %q, %v; want %q", c.status, n.State, err, c.want)
		}
		if n.Currency != "ZAR" || n.PlacedAt.Hour() != 9 {
			t.Errorf("%s: currency %s, placed %s", c.status, n.Currency, n.PlacedAt)
		}
	}
}
