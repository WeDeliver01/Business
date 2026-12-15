// Package audit writes the append-only audit trail in the same transaction as the change.
package audit

import (
	"context"
	"encoding/json"

	"github.com/google/uuid"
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

// Platform writes a platform_audit row for an action taken from the platform console and, when
// the action concerns a business, that business's own audit row as support.<action>, so its
// owner sees what the people running the service did.
func Platform(ctx context.Context, tx pgx.Tx, action, targetType, targetID string, biz *uuid.UUID, detail any) error {
	p := authz.From(ctx)
	if p == nil {
		return httpx.Unauthorized
	}
	d := []byte("{}")
	if detail != nil {
		var err error
		if d, err = json.Marshal(detail); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `INSERT INTO platform_audit (actor_user_id, actor_label, action, target_type, target_id, business_id, detail, ip)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, p.UserID, p.Email, action, targetType, targetID, biz, d, httpx.ClientIP(ctx)); err != nil {
		return err
	}
	if biz == nil {
		return nil
	}
	_, err := tx.Exec(ctx, `INSERT INTO audit_logs (business_id, actor_user_id, action, entity_type, entity_id, after, request_id, ip)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, *biz, p.UserID, "support."+action, targetType, targetID, d, httpx.RequestID(ctx), httpx.ClientIP(ctx))
	return err
}
