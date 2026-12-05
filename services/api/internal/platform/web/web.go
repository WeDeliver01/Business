// Package web is the glue between handlers and the tenant transaction: decode, authorise,
// run in one transaction, respond.
package web

import (
	"context"
	"database/sql/driver"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
)

// Fn is the body of a tenant-scoped handler.
type Fn[T any] func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (T, error)

// Tx runs fn inside one tenant-scoped transaction and writes the result with status.
func Tx[T any](db *database.DB, w http.ResponseWriter, r *http.Request, status int, fn Fn[T]) {
	p := authz.From(r.Context())
	if p == nil {
		httpx.Fail(w, r, httpx.Unauthorized)
		return
	}
	var out T
	err := db.Tx(r.Context(), p.Scope(), func(tx pgx.Tx) error {
		var err error
		out, err = fn(r.Context(), tx, p)
		return err
	})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if status == http.StatusNoContent {
		w.WriteHeader(status)
		return
	}
	httpx.JSON(w, status, out)
}

// Body decodes the request into a new T, then runs fn with it in a transaction.
func Body[In any, Out any](db *database.DB, w http.ResponseWriter, r *http.Request, status int, fn func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in In) (Out, error)) {
	var in In
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	Tx(db, w, r, status, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (Out, error) {
		return fn(ctx, tx, p, in)
	})
}

// ID reads a UUID path parameter or fails the request.
func ID(r *http.Request, name string) (uuid.UUID, error) {
	id, err := uuid.Parse(chi.URLParam(r, name))
	if err != nil {
		return uuid.Nil, httpx.NotFound(strings.TrimSuffix(name, "ID"))
	}
	return id, nil
}

// Query helpers. Bad values are client errors, never silently ignored.

func QDate(r *http.Request, name string, def time.Time) (time.Time, error) {
	v := r.URL.Query().Get(name)
	if v == "" {
		return def, nil
	}
	t, err := time.Parse(time.DateOnly, v)
	if err != nil {
		return def, httpx.BadRequest("invalid_query", "%s must be YYYY-MM-DD", name)
	}
	return t, nil
}

func QUUID(r *http.Request, name string) (*uuid.UUID, error) {
	v := r.URL.Query().Get(name)
	if v == "" {
		return nil, nil
	}
	id, err := uuid.Parse(v)
	if err != nil {
		return nil, httpx.BadRequest("invalid_query", "%s must be an id", name)
	}
	return &id, nil
}

func QInt(r *http.Request, name string, def, min, max int) (int, error) {
	v := r.URL.Query().Get(name)
	if v == "" {
		return def, nil
	}
	n, err := strconv.Atoi(v)
	if err != nil || n < min || n > max {
		return def, httpx.BadRequest("invalid_query", "%s must be a whole number from %d to %d", name, min, max)
	}
	return n, nil
}

func QString(r *http.Request, name string) string { return strings.TrimSpace(r.URL.Query().Get(name)) }

// Today is the business date. South Africa has one time zone and no daylight saving.
func Today() time.Time {
	loc, err := time.LoadLocation("Africa/Johannesburg")
	if err != nil {
		loc = time.FixedZone("SAST", 2*3600)
	}
	n := time.Now().In(loc)
	return time.Date(n.Year(), n.Month(), n.Day(), 0, 0, 0, 0, time.UTC)
}

// Date is a calendar date that marshals as YYYY-MM-DD.
type Date struct{ time.Time }

func (d Date) MarshalJSON() ([]byte, error) {
	if d.IsZero() {
		return []byte("null"), nil
	}
	return []byte(`"` + d.Format(time.DateOnly) + `"`), nil
}

func (d *Date) UnmarshalJSON(b []byte) error {
	s := strings.Trim(string(b), `"`)
	if s == "" || s == "null" {
		d.Time = time.Time{}
		return nil
	}
	t, err := time.Parse(time.DateOnly, s)
	if err != nil {
		return httpx.BadRequest("invalid_date", "dates must be YYYY-MM-DD")
	}
	d.Time = t
	return nil
}

func D(t time.Time) Date { return Date{t} }

func Ptr[T any](v T) *T { return &v }

// Scan lets pgx read DATE columns into Date.
func (d *Date) Scan(src any) error {
	switch v := src.(type) {
	case time.Time:
		d.Time = time.Date(v.Year(), v.Month(), v.Day(), 0, 0, 0, 0, time.UTC)
		return nil
	case nil:
		d.Time = time.Time{}
		return nil
	case string:
		t, err := time.Parse(time.DateOnly, v)
		d.Time = t
		return err
	}
	return httpx.E(500, "scan", "cannot scan %T into Date", src)
}

// Value writes Date as a DATE parameter (NULL when zero).
func (d Date) Value() (driver.Value, error) {
	if d.IsZero() {
		return nil, nil
	}
	return d.Format(time.DateOnly), nil
}
