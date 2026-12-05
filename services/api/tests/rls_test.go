package tests

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

// TestRowLevelSecurityWithoutAppFilters proves isolation does not depend on application code:
// queries with no business filter at all, run as the API's database role, see only the scoped
// business, see nothing when unscoped, and cannot write rows for another business.
func TestRowLevelSecurityWithoutAppFilters(t *testing.T) {
	env := testkit.New(t)
	a := env.Signup("Alpha Rls", true)
	b := env.Signup("Beta Rls", true)
	customer(t, a, "Alpha's client")
	ctx := context.Background()
	alpha, beta := uuid.MustParse(a.Biz), uuid.MustParse(b.Biz)

	tables := []string{"customers", "accounts", "journal_entries", "journal_lines", "tax_rates", "audit_logs"}
	err := env.DB.Tx(ctx, database.Scope{BusinessID: beta, UserID: uuid.New()}, func(tx pgx.Tx) error {
		for _, table := range tables {
			var foreign int
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM `+table+` WHERE business_id <> $1`, beta).Scan(&foreign); err != nil {
				t.Fatalf("%s: %v", table, err)
			}
			if foreign != 0 {
				t.Errorf("%s: scoped to Beta, %d rows of another business are visible", table, foreign)
			}
		}
		var own int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM accounts`).Scan(&own); err != nil || own == 0 {
			t.Fatalf("Beta should see its own chart of accounts: %d %v", own, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// No scope set: policies compare with NULL, so nothing is visible.
	for _, table := range tables {
		var n int
		if err := env.DB.Pool.QueryRow(ctx, `SELECT count(*) FROM `+table).Scan(&n); err != nil {
			t.Fatalf("%s: %v", table, err)
		}
		if n != 0 {
			t.Errorf("%s: %d rows visible without a business scope", table, n)
		}
	}

	// Writing a row for Alpha while scoped to Beta is refused by the policy's WITH CHECK.
	err = env.DB.Tx(ctx, database.Scope{BusinessID: beta, UserID: uuid.New()}, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `INSERT INTO customers (business_id, name) VALUES ($1, 'Planted')`, alpha)
		return err
	})
	if err == nil {
		t.Fatal("a row for another business was written")
	}
}
