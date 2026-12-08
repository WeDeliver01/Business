// Package testkit starts the real API against a fresh Postgres database for integration tests.
// Set TEST_DATABASE_URL to an admin connection (default postgres://postgres@localhost:5432/postgres).
package testkit

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/mailer"
	"github.com/wedeliver01/business-os/services/api/internal/server"
	"github.com/wedeliver01/business-os/services/api/migrations"
)

type Env struct {
	T        *testing.T
	Server   *httptest.Server
	DB       *database.DB // bos_app pool: subject to RLS
	AdminURL string       // owner connection to the test database
	Mailer   *mailer.Log
	Config   config.Config
}

// New creates a database, migrates it and starts the API. Everything is torn down at cleanup.
func New(t *testing.T) *Env { t.Helper(); return NewWith(t, nil) }

// NewWith is New with a chance to change the configuration before the API starts.
func NewWith(t *testing.T, configure func(*config.Config)) *Env {
	t.Helper()
	if os.Getenv("TEST_LOG") == "" {
		slog.SetDefault(slog.New(slog.NewTextHandler(io.Discard, nil)))
	}
	admin := os.Getenv("TEST_DATABASE_URL")
	if admin == "" {
		admin = "postgres://postgres@localhost:5432/postgres?sslmode=disable"
	}
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, admin)
	if err != nil {
		t.Skipf("no test database: %v", err)
	}
	b := make([]byte, 6)
	_, _ = rand.Read(b)
	name := "bos_test_" + hex.EncodeToString(b)
	_, _ = conn.Exec(ctx, `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'bos_app') THEN
		CREATE ROLE bos_app LOGIN PASSWORD 'bos_app' NOSUPERUSER NOBYPASSRLS; END IF; END $$`)
	if _, err := conn.Exec(ctx, "CREATE DATABASE "+name); err != nil {
		t.Fatalf("create db: %v", err)
	}
	conn.Close(ctx)

	u, _ := url.Parse(admin)
	u.Path = "/" + name
	ownerURL := u.String()
	appU := *u
	appU.User = url.UserPassword("bos_app", "bos_app")
	appURL := appU.String()

	if err := database.Migrate(ctx, ownerURL, migrations.FS); err != nil {
		t.Fatalf("migrate: %v", err)
	}
	db, err := database.Open(ctx, appURL)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	cfg := config.Config{Env: "test", DatabaseURL: appURL, AppSecret: []byte("test-secret-test-secret-test-secret"),
		EncryptionKey: []byte("0123456789abcdef0123456789abcdef"), PublicURL: "http://localhost:3000",
		AccessTokenTTL: 15 * 60 * 1e9, RefreshTokenTTL: 24 * 3600 * 1e9, StorageDriver: "local", StorageDir: t.TempDir(),
		MaxUploadBytes: 5 << 20, AuthRatePerMin: 6000, AuthBurst: 1000, StoreAllowPrivateHosts: true}
	if configure != nil {
		configure(&cfg)
	}
	m := &mailer.Log{}
	h, err := server.New(server.Deps{Config: cfg, DB: db, Mailer: m})
	if err != nil {
		t.Fatalf("server: %v", err)
	}
	srv := httptest.NewServer(h)
	t.Cleanup(func() {
		srv.Close()
		db.Close()
		c, err := pgx.Connect(context.Background(), admin)
		if err == nil {
			_, _ = c.Exec(context.Background(), "DROP DATABASE IF EXISTS "+name+" WITH (FORCE)")
			c.Close(context.Background())
		}
	})
	return &Env{T: t, Server: srv, DB: db, AdminURL: ownerURL, Mailer: m, Config: cfg}
}

// Client is a browser-like client: cookie jar plus the CSRF header.
type Client struct {
	env  *Env
	http *http.Client
	Biz  string // business id for B()
}

func (e *Env) Client() *Client {
	jar, _ := cookiejar.New(nil)
	return &Client{env: e, http: &http.Client{Jar: jar}}
}

// Do sends a JSON request and decodes the response into out (if non-nil). It returns the status.
func (c *Client) Do(method, path string, body any, out any) int {
	c.env.T.Helper()
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			c.env.T.Fatal(err)
		}
		rd = bytes.NewReader(b)
	}
	req, _ := http.NewRequest(method, c.env.Server.URL+path, rd)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("X-Requested-With", "test")
	res, err := c.http.Do(req)
	if err != nil {
		c.env.T.Fatal(err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	if out != nil && len(raw) > 0 {
		if err := json.Unmarshal(raw, out); err != nil {
			c.env.T.Fatalf("%s %s: decode %d %s: %v", method, path, res.StatusCode, raw, err)
		}
	}
	return res.StatusCode
}

// Raw sends any request and returns status and body.
func (c *Client) Raw(req *http.Request) (int, []byte) {
	req.Header.Set("X-Requested-With", "test")
	res, err := c.http.Do(req)
	if err != nil {
		c.env.T.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, b
}

func (c *Client) URL(path string) string { return c.env.Server.URL + path }

// Must is Do that fails the test unless the status matches.
func (c *Client) Must(want int, method, path string, body any, out any) {
	c.env.T.Helper()
	var raw json.RawMessage
	got := c.Do(method, path, body, &raw)
	if got != want {
		c.env.T.Fatalf("%s %s: status %d, want %d: %s", method, path, got, want, raw)
	}
	if out != nil && len(raw) > 0 {
		if err := json.Unmarshal(raw, out); err != nil {
			c.env.T.Fatal(err)
		}
	}
}

// B prefixes a business-scoped path.
func (c *Client) B(path string) string { return "/api/v1/businesses/" + c.Biz + path }

// Signup registers a user and creates a VAT-registered business; returns the client.
func (e *Env) Signup(name string, vat bool) *Client {
	e.T.Helper()
	c := e.Client()
	email := strings.ToLower(strings.ReplaceAll(name, " ", ".")) + "@example.co.za"
	c.Must(201, "POST", "/api/v1/auth/register", map[string]any{"email": email, "password": "correct horse battery staple", "full_name": name, "accept_terms": true, "acknowledge_privacy": true, "acknowledge_future_services": true}, nil)
	body := map[string]any{"legal_name": name + " (Pty) Ltd", "vat_registered": vat}
	if vat {
		body["vat_number"] = "4123456789"
	}
	var biz struct{ ID string }
	c.Must(201, "POST", "/api/v1/businesses", body, &biz)
	c.Biz = biz.ID
	return c
}

// Account looks up an account id by code.
func (c *Client) Account(code string) string {
	c.env.T.Helper()
	var res struct {
		Data []struct{ ID, Code string }
	}
	c.Must(200, "GET", c.B("/accounts"), nil, &res)
	for _, a := range res.Data {
		if a.Code == code {
			return a.ID
		}
	}
	c.env.T.Fatalf("account %s not found", code)
	return ""
}

// TaxRate looks up a tax rate id by code.
func (c *Client) TaxRate(code string) string {
	c.env.T.Helper()
	var res struct {
		Data []struct{ ID, Code string }
	}
	c.Must(200, "GET", c.B("/tax-rates"), nil, &res)
	for _, a := range res.Data {
		if a.Code == code {
			return a.ID
		}
	}
	c.env.T.Fatalf("tax rate %s not found", code)
	return ""
}

func Sprintf(f string, a ...any) string { return fmt.Sprintf(f, a...) }

// RawNoCSRF sends a request with the client's cookies but without the CSRF header.
func (c *Client) RawNoCSRF(req *http.Request) (int, []byte) {
	res, err := c.http.Do(req)
	if err != nil {
		c.env.T.Fatal(err)
	}
	defer res.Body.Close()
	b, _ := io.ReadAll(res.Body)
	return res.StatusCode, b
}

// Invite adds a new person to owner's business with a role, through the emailed invitation.
func (e *Env) Invite(owner *Client, name, role string) *Client {
	e.T.Helper()
	email := strings.ToLower(strings.ReplaceAll(name, " ", ".")) + "@example.co.za"
	owner.Must(201, "POST", owner.B("/invitations"), map[string]any{"email": email, "role": role}, nil)
	msg, ok := e.Mailer.Last()
	i := strings.Index(msg.Text, "token=")
	if !ok || msg.To != email || i < 0 {
		e.T.Fatalf("no invitation email for %s", email)
	}
	token := strings.Fields(msg.Text[i+len("token="):])[0]
	c := e.Client()
	c.Must(201, "POST", "/api/v1/auth/register", map[string]any{"email": email, "password": "correct horse battery staple", "full_name": name, "accept_terms": true, "acknowledge_privacy": true, "acknowledge_future_services": true}, nil)
	c.Must(200, "POST", "/api/v1/invitations/accept", map[string]any{"token": token}, nil)
	c.Biz = owner.Biz
	return c
}
