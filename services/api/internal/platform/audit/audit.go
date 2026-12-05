// Package audit writes the append-only audit trail in the same transaction as the change.
package audit

import (
	"context"
	"encoding/json"

	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
)

// Record writes one audit row. before and after may be nil; they are stored as JSON.
func Record(ctx context.Context, tx pgx.Tx, action, entityType, entityID string, before, after any) error {
	p := authz.From(ctx)
	var actor any
	var biz any
	if p != nil {
		actor = p.UserID
		biz = p.BusinessID
	}
	b, err := marshal(before)
	if err != nil {
		return err
	}
	a, err := marshal(after)
	if err != nil {
		return err
	}
	_, err = tx.Exec(ctx, `
		INSERT INTO audit_logs (business_id, actor_user_id, action, entity_type, entity_id, before, after, request_id, ip)
		VALUES (coalesce($1, app_business_id()), $2, $3, $4, $5, $6, $7, $8, $9)`,
		biz, actor, action, entityType, entityID, b, a, httpx.RequestID(ctx), httpx.ClientIP(ctx))
	return err
}

func marshal(v any) ([]byte, error) {
	if v == nil {
		return nil, nil
	}
	return json.Marshal(v)
}
