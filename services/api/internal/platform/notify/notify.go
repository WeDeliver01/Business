// Package notify writes in-app notifications inside the caller's transaction, so a rolled-back
// change never leaves a notification behind. Links are relative to the business (/b/{id}).
package notify

import (
	"context"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
)

// Msg is one notification.
type Msg struct {
	Kind       string
	Title      string
	Body       string
	Link       string
	EntityType string
	EntityID   *uuid.UUID
}

// User notifies one member. People are not notified about their own actions, and a user who is
// no longer an active member is skipped.
func User(ctx context.Context, tx pgx.Tx, userID *uuid.UUID, m Msg) error {
	if userID == nil {
		return nil
	}
	if p := authz.From(ctx); p != nil && p.UserID == *userID {
		return nil
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO notifications (business_id, user_id, kind, title, body, link, entity_type, entity_id)
		SELECT m.business_id, m.user_id, $2, $3, nullif($4,''), nullif($5,''), nullif($6,''), $7
		FROM business_members m
		WHERE m.business_id = app_business_id() AND m.user_id = $1 AND m.status = 'active'`,
		*userID, m.Kind, m.Title, m.Body, m.Link, m.EntityType, m.EntityID)
	return err
}

// Holders notifies every active member holding perm, except the actor.
func Holders(ctx context.Context, tx pgx.Tx, perm authz.Permission, m Msg) error {
	var actor *uuid.UUID
	if p := authz.From(ctx); p != nil {
		actor = &p.UserID
	}
	_, err := tx.Exec(ctx, `
		INSERT INTO notifications (business_id, user_id, kind, title, body, link, entity_type, entity_id)
		SELECT m.business_id, m.user_id, $2, $3, nullif($4,''), nullif($5,''), nullif($6,''), $7
		FROM business_members m
		WHERE m.business_id = app_business_id() AND m.status = 'active'
		  AND ($8::uuid IS NULL OR m.user_id <> $8)
		  AND (m.role = 'owner' OR EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role = m.role AND rp.permission = $1))`,
		string(perm), m.Kind, m.Title, m.Body, m.Link, m.EntityType, m.EntityID, actor)
	return err
}

// IsMember reports whether userID is an active member of the business in context.
func IsMember(ctx context.Context, tx pgx.Tx, userID uuid.UUID) (bool, error) {
	var ok bool
	err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM business_members WHERE business_id = app_business_id() AND user_id = $1 AND status = 'active')`, userID).Scan(&ok)
	return ok, err
}
