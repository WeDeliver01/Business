// Package database owns the connection pool, migrations and the tenant-scoped transaction.
//
// Every query that touches tenant data runs inside Tx with a Scope. Tx sets app.business_id and
// app.user_id for the transaction only (set_config(..., true)), and Postgres row-level security
// does the rest. Code that forgets a WHERE business_id = ... still cannot see another tenant.
package database

import (
	"context"
	"errors"
	"fmt"
	"io/fs"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"
)

// Scope is the tenant context of a transaction. A zero BusinessID means no tenant: only global
// tables and the caller's own memberships are visible.
type Scope struct {
	BusinessID uuid.UUID
	UserID     uuid.UUID
	// PlatformAdmin opens the platform console's narrow policies (businesses, members,
	// subscriptions, invitations, platform payments). Only the console sets it, after checking
	// the caller is a platform admin signed in with the second factor.
	PlatformAdmin bool
}

type DB struct {
	Pool *pgxpool.Pool
}

func Open(ctx context.Context, url string) (*DB, error) {
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		return nil, err
	}
	cfg.MaxConns = 20
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, err
	}
	return &DB{Pool: pool}, nil
}

func (d *DB) Close() { d.Pool.Close() }

// Tx runs fn in one transaction with the tenant scope applied. It commits when fn returns nil.
// The ledger's balance check is a deferred constraint, so an unbalanced journal fails here at
// COMMIT even if fn returned nil.
func (d *DB) Tx(ctx context.Context, s Scope, fn func(tx pgx.Tx) error) error {
	tx, err := d.Pool.BeginTx(ctx, pgx.TxOptions{})
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx) //nolint:errcheck // no-op after commit
	if err := ApplyScope(ctx, tx, s); err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ApplyScope sets the RLS context on an open transaction.
func ApplyScope(ctx context.Context, tx pgx.Tx, s Scope) error {
	b, u := "", ""
	if s.BusinessID != uuid.Nil {
		b = s.BusinessID.String()
	}
	if s.UserID != uuid.Nil {
		u = s.UserID.String()
	}
	admin := ""
	if s.PlatformAdmin {
		admin = "on"
	}
	_, err := tx.Exec(ctx, `SELECT set_config('app.business_id', $1, true), set_config('app.user_id', $2, true),
		set_config('app.platform_admin', $3, true)`, b, u, admin)
	return err
}

// Migrate applies pending migrations using the owner connection string.
func Migrate(ctx context.Context, url string, migrations fs.FS) error {
	cfg, err := pgx.ParseConfig(url)
	if err != nil {
		return err
	}
	db := stdlib.OpenDB(*cfg)
	defer db.Close()
	goose.SetBaseFS(migrations)
	goose.SetLogger(goose.NopLogger())
	if err := goose.SetDialect("postgres"); err != nil {
		return err
	}
	return goose.UpContext(ctx, db, ".")
}

// IsUnique reports a unique-violation, optionally on a named constraint.
func IsUnique(err error, constraint string) bool {
	var pe *pgconn.PgError
	if errors.As(err, &pe) && pe.Code == "23505" {
		return constraint == "" || pe.ConstraintName == constraint
	}
	return false
}

// PgError unwraps a Postgres error.
func PgError(err error) (*pgconn.PgError, bool) {
	var pe *pgconn.PgError
	if errors.As(err, &pe) {
		return pe, true
	}
	return nil, false
}

// NotFound reports pgx.ErrNoRows.
func NotFound(err error) bool { return errors.Is(err, pgx.ErrNoRows) }

// Querier is satisfied by pgx.Tx and the pool.
type Querier interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// Collect scans rows into structs by column name (db tags).
func Collect[T any](rows pgx.Rows, err error) ([]T, error) {
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByNameLax[T])
	if err != nil {
		return nil, fmt.Errorf("collect: %w", err)
	}
	if out == nil {
		out = []T{}
	}
	return out, nil
}

// One scans exactly one row into a struct.
func One[T any](rows pgx.Rows, err error) (T, error) {
	var zero T
	if err != nil {
		return zero, err
	}
	return pgx.CollectExactlyOneRow(rows, pgx.RowToStructByNameLax[T])
}
