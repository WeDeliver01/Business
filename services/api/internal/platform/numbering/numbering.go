// Package numbering issues gap-free, per-business document numbers inside the caller's
// transaction, so a rolled-back document never burns a number.
package numbering

import (
	"context"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// Next returns the next number for kind, e.g. Next(ctx, tx, biz, "INV") -> "INV-000042".
func Next(ctx context.Context, tx pgx.Tx, businessID uuid.UUID, kind string) (string, int64, error) {
	var n int64
	err := tx.QueryRow(ctx, `
		INSERT INTO number_sequences (business_id, kind, next_value) VALUES ($1, $2, 2)
		ON CONFLICT (business_id, kind) DO UPDATE SET next_value = number_sequences.next_value + 1
		RETURNING next_value - 1`, businessID, kind).Scan(&n)
	if err != nil {
		return "", 0, err
	}
	return fmt.Sprintf("%s-%06d", kind, n), n, nil
}
