package tests

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/pquerna/otp/totp"
	"github.com/wedeliver01/business-os/services/api/internal/console"
	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

func wantCode(t *testing.T, c *testkit.Client, method, path string, body any, status int, code string) {
	t.Helper()
	var e apiErr
	if got := c.Do(method, path, body, &e); got != status || e.Error.Code != code {
		t.Fatalf("%s %s: status %d code %q, want %d %q", method, path, got, e.Error.Code, status, code)
	}
}

type consoleBiz struct {
	ID               string     `json:"id"`
	Slug             string     `json:"slug"`
	Plan             string     `json:"plan"`
	Status           string     `json:"status"`
	TrialEndsAt      *time.Time `json:"trial_ends_at"`
	CurrentPeriodEnd *time.Time `json:"current_period_end"`
	PaymentReference string     `json:"payment_reference"`
	SuspendedAt      *time.Time `json:"suspended_at"`
	OwnerEmail       string     `json:"owner_email"`
	Attention        string     `json:"attention"`
	MemberList       []struct {
		Email  string `json:"email"`
		Role   string `json:"role"`
		UserID string `json:"user_id"`
	} `json:"member_list"`
	Payments []struct {
		PeriodStart string `json:"period_start"`
		PeriodEnd   string `json:"period_end"`
	} `json:"payments"`
	History []struct {
		Action string `json:"action"`
	} `json:"history"`
}

// enableMFA turns on two-factor for the signed-in client and returns the TOTP secret.
func enableMFA(t *testing.T, c *testkit.Client) string {
	t.Helper()
	var setup struct{ Secret string }
	c.Must(200, "POST", "/api/v1/me/mfa/setup", map[string]any{}, &setup)
	code, err := totp.GenerateCode(setup.Secret, time.Now())
	if err != nil {
		t.Fatal(err)
	}
	c.Must(204, "POST", "/api/v1/me/mfa/enable", map[string]any{"code": code}, nil)
	return setup.Secret
}

// The platform console is for platform admins on a second-factor session. It manages billing and
// access across businesses, and opens nothing else: an admin is still a stranger to a business's
// own routes, and a business is closed to its members while suspended.
func TestPlatformConsole(t *testing.T) {
	env := testkit.New(t)
	ctx := context.Background()
	owner := env.Signup("Karoo Leather", true)
	other := env.Signup("Marula Foods", false)

	admin := env.Client()
	adminEmail := "ops@example.co.za"
	admin.Must(201, "POST", "/api/v1/auth/register", map[string]any{"email": adminEmail, "password": "correct horse battery staple", "full_name": "Platform Ops"}, nil)

	// Before the grant the console is closed; the grant needs an existing account.
	wantCode(t, admin, "GET", "/api/v1/admin/overview", nil, 403, "not_platform_admin")
	wantCode(t, owner, "GET", "/api/v1/admin/businesses", nil, 403, "not_platform_admin")
	if err := console.Grant(ctx, env.DB, "nobody@example.co.za"); err == nil || !strings.Contains(err.Error(), "register") {
		t.Fatalf("granting an unknown email: %v", err)
	}
	if err := console.Grant(ctx, env.DB, adminEmail); err != nil {
		t.Fatal(err)
	}
	var me struct {
		PlatformAdmin bool `json:"platform_admin"`
	}
	admin.Must(200, "GET", "/api/v1/me", nil, &me)
	if !me.PlatformAdmin {
		t.Fatal("/me should report platform_admin")
	}

	// A platform admin without two-factor is asked to turn it on; enabling it upgrades this session.
	wantCode(t, admin, "GET", "/api/v1/admin/overview", nil, 403, "mfa_required")
	secret := enableMFA(t, admin)
	admin.Must(200, "GET", "/api/v1/admin/overview", nil, nil)

	// A session from before two-factor (or a password-only one) is not enough.
	conn, err := pgx.Connect(ctx, env.AdminURL)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	if _, err := conn.Exec(ctx, `UPDATE sessions SET second_factor = false FROM users u WHERE u.id = sessions.user_id AND u.email = $1`, adminEmail); err != nil {
		t.Fatal(err)
	}
	wantCode(t, admin, "GET", "/api/v1/admin/overview", nil, 403, "second_factor_required")
	admin = env.Client()
	var login struct {
		MFARequired bool   `json:"mfa_required"`
		MFAToken    string `json:"mfa_token"`
	}
	admin.Must(200, "POST", "/api/v1/auth/login", map[string]any{"email": adminEmail, "password": "correct horse battery staple"}, &login)
	code, _ := totp.GenerateCode(secret, time.Now())
	admin.Must(200, "POST", "/api/v1/auth/mfa/verify", map[string]any{"mfa_token": login.MFAToken, "code": code}, nil)

	var ov console.Overview
	admin.Must(200, "GET", "/api/v1/admin/overview", nil, &ov)
	if ov.Counts.Businesses != 2 || ov.Counts.Trialing != 2 || ov.Counts.Users != 3 || !ov.EFTConfigured || len(ov.Plans) != 4 {
		t.Fatalf("overview %+v", ov.Counts)
	}

	// The console does not make the admin a member: business routes still answer 404.
	if got := admin.Do("GET", owner.B(""), nil, nil); got != 404 {
		t.Fatalf("admin on a business route: %d, want 404", got)
	}
	if got := admin.Do("GET", owner.B("/accounts"), nil, nil); got != 404 {
		t.Fatalf("admin on the books: %d, want 404", got)
	}

	var list struct{ Data []consoleBiz }
	admin.Must(200, "GET", "/api/v1/admin/businesses?q=karoo", nil, &list)
	if len(list.Data) != 1 || list.Data[0].ID != owner.Biz || !strings.HasPrefix(list.Data[0].PaymentReference, "MYB") ||
		list.Data[0].OwnerEmail != "karoo.leather@example.co.za" || list.Data[0].Status != "trialing" {
		t.Fatalf("search: %+v", list.Data)
	}
	biz := list.Data[0]

	// An EFT payment during the trial starts the paid month when the trial ends.
	var paid struct {
		Payment struct {
			PeriodStart string `json:"period_start"`
			PeriodEnd   string `json:"period_end"`
		} `json:"payment"`
		Business consoleBiz `json:"business"`
	}
	admin.Must(201, "POST", "/api/v1/admin/businesses/"+biz.ID+"/payments", map[string]any{"amount_cents": 49900, "reference": biz.PaymentReference}, &paid)
	trialEnd := biz.TrialEndsAt.In(time.FixedZone("SAST", 7200)).Format(time.DateOnly)
	start, _ := time.Parse(time.DateOnly, trialEnd)
	start = start.AddDate(0, 0, 1)
	wantEnd := start.AddDate(0, 1, -1)
	if paid.Payment.PeriodStart != start.Format(time.DateOnly) || paid.Payment.PeriodEnd != wantEnd.Format(time.DateOnly) || paid.Business.Status != "active" {
		t.Fatalf("payment period %s to %s status %s; trial ended %s", paid.Payment.PeriodStart, paid.Payment.PeriodEnd, paid.Business.Status, trialEnd)
	}
	if msg, ok := env.Mailer.Last(); !ok || msg.To != "karoo.leather@example.co.za" || !strings.Contains(msg.Text, "R499.00") {
		t.Fatalf("receipt email: %+v", msg)
	}
	// The next payment continues from where the last one ends.
	admin.Must(201, "POST", "/api/v1/admin/businesses/"+biz.ID+"/payments", map[string]any{"amount_cents": 99800, "months": 2}, &paid)
	if paid.Payment.PeriodStart != wantEnd.AddDate(0, 0, 1).Format(time.DateOnly) || len(paid.Business.Payments) != 2 {
		t.Fatalf("second payment starts %s, want the day after %s", paid.Payment.PeriodStart, wantEnd.Format(time.DateOnly))
	}
	wantCode(t, admin, "POST", "/api/v1/admin/businesses/"+biz.ID+"/payments", map[string]any{"amount_cents": 0}, 422, "validation_failed")

	// The owner sees the bank details, their reference and their payments; nobody else's.
	var sub struct {
		Status           string `json:"status"`
		PaymentReference string `json:"payment_reference"`
		EFT              *struct {
			AccountNumber string `json:"account_number"`
		} `json:"eft"`
		Payments []struct {
			AmountCents int64 `json:"amount_cents"`
		} `json:"payments"`
	}
	owner.Must(200, "GET", owner.B("/subscription"), nil, &sub)
	if sub.Status != "active" || sub.PaymentReference != biz.PaymentReference || sub.EFT == nil || sub.EFT.AccountNumber != "62000000001" || len(sub.Payments) != 2 {
		t.Fatalf("owner subscription: %+v", sub)
	}
	other.Must(200, "GET", other.B("/subscription"), nil, &sub)
	if len(sub.Payments) != 0 || sub.PaymentReference == biz.PaymentReference {
		t.Fatalf("another business sees %d payments, reference %s", len(sub.Payments), sub.PaymentReference)
	}

	// Plan and status by hand.
	var detail consoleBiz
	admin.Must(200, "PATCH", "/api/v1/admin/businesses/"+biz.ID+"/subscription", map[string]any{"plan": "growth", "status": "past_due"}, &detail)
	if detail.Plan != "growth" || detail.Status != "past_due" || detail.Attention != "Payment overdue" {
		t.Fatalf("after update: %+v", detail)
	}
	wantCode(t, admin, "PATCH", "/api/v1/admin/businesses/"+biz.ID+"/subscription", map[string]any{"plan": "gold"}, 422, "validation_failed")

	// Suspension closes the business to its members, except what they need to pay.
	wantCode(t, admin, "POST", "/api/v1/admin/businesses/"+biz.ID+"/suspend", map[string]any{"reason": ""}, 422, "validation_failed")
	admin.Must(200, "POST", "/api/v1/admin/businesses/"+biz.ID+"/suspend", map[string]any{"reason": "Subscription unpaid since October"}, &detail)
	wantCode(t, owner, "GET", owner.B("/accounts"), nil, 403, "business_suspended")
	wantCode(t, owner, "POST", owner.B("/customers"), map[string]any{"name": "Someone"}, 403, "business_suspended")
	var b struct {
		SuspendedReason *string `json:"suspended_reason"`
	}
	owner.Must(200, "GET", owner.B(""), nil, &b)
	if b.SuspendedReason == nil || *b.SuspendedReason != "Subscription unpaid since October" {
		t.Fatalf("suspended business: %+v", b)
	}
	owner.Must(200, "GET", owner.B("/subscription"), nil, nil)
	other.Must(200, "GET", other.B("/accounts"), nil, nil)
	wantCode(t, admin, "POST", "/api/v1/admin/businesses/"+biz.ID+"/suspend", map[string]any{"reason": "again"}, 409, "already_suspended")
	admin.Must(200, "POST", "/api/v1/admin/businesses/"+biz.ID+"/reactivate", nil, &detail)
	owner.Must(200, "GET", owner.B("/accounts"), nil, nil)

	// The business's own audit log shows what support did.
	var logs struct {
		Data []struct{ Action string } `json:"data"`
	}
	owner.Must(200, "GET", owner.B("/audit-logs?limit=50"), nil, &logs)
	seen := map[string]bool{}
	for _, l := range logs.Data {
		seen[l.Action] = true
	}
	for _, a := range []string{"support.payment.record", "support.subscription.update", "support.business.suspend", "support.business.reactivate"} {
		if !seen[a] {
			t.Fatalf("business audit log lacks %s: %v", a, seen)
		}
	}

	// Access: an existing account is added, anyone else is invited; the last owner stays.
	var added struct {
		Outcome  string     `json:"outcome"`
		Business consoleBiz `json:"business"`
	}
	admin.Must(201, "POST", "/api/v1/admin/businesses/"+biz.ID+"/members", map[string]any{"email": "Marula.Foods@example.co.za", "role": "accountant"}, &added)
	if added.Outcome != "added" {
		t.Fatalf("existing account: %s", added.Outcome)
	}
	other.Must(200, "GET", "/api/v1/businesses/"+biz.ID+"/accounts", nil, nil)
	admin.Must(201, "POST", "/api/v1/admin/businesses/"+biz.ID+"/members", map[string]any{"email": "new.bookkeeper@example.co.za", "role": "viewer"}, &added)
	if msg, _ := env.Mailer.Last(); added.Outcome != "invited" || msg.To != "new.bookkeeper@example.co.za" || !strings.Contains(msg.Text, "token=") {
		t.Fatalf("invite: %s %+v", added.Outcome, msg)
	}
	var ownerID string
	for _, m := range added.Business.MemberList {
		if m.Role == "owner" {
			ownerID = m.UserID
		}
	}
	wantCode(t, admin, "PATCH", "/api/v1/admin/businesses/"+biz.ID+"/members/"+ownerID, map[string]any{"role": "viewer"}, 422, "last_owner")

	// People: unlock, sign out everywhere, never on yourself.
	var users struct {
		Data []struct {
			ID            string `json:"id"`
			Email         string `json:"email"`
			PlatformAdmin bool   `json:"platform_admin"`
			Businesses    int    `json:"businesses"`
		} `json:"data"`
	}
	admin.Must(200, "GET", "/api/v1/admin/users?q=ops@", nil, &users)
	if len(users.Data) != 1 || !users.Data[0].PlatformAdmin {
		t.Fatalf("user search: %+v", users.Data)
	}
	adminID := users.Data[0].ID
	wantCode(t, admin, "POST", "/api/v1/admin/users/"+adminID+"/sign-out", nil, 422, "self")
	admin.Must(200, "POST", "/api/v1/admin/users/"+ownerID+"/unlock", nil, nil)
	admin.Must(200, "POST", "/api/v1/admin/users/"+ownerID+"/sign-out", nil, nil)
	if got := owner.Do("GET", owner.B(""), nil, nil); got != 401 {
		t.Fatalf("signed-out owner: %d, want 401", got)
	}

	// Platform admins: add by email, never remove yourself.
	var admins struct{ Data []console.Admin }
	admin.Must(201, "POST", "/api/v1/admin/admins", map[string]any{"email": "marula.foods@example.co.za"}, &admins)
	if len(admins.Data) != 2 {
		t.Fatalf("admins: %d", len(admins.Data))
	}
	wantCode(t, admin, "DELETE", "/api/v1/admin/admins/"+adminID, nil, 422, "self")
	admin.Must(204, "DELETE", "/api/v1/admin/admins/"+admins.Data[1].UserID.String(), nil, nil)

	var audit struct {
		Data []struct{ Action string } `json:"data"`
	}
	admin.Must(200, "GET", "/api/v1/admin/audit", nil, &audit)
	if len(audit.Data) < 10 || audit.Data[0].Action != "admin.revoke" || audit.Data[len(audit.Data)-1].Action != "admin.grant" {
		t.Fatalf("console audit: %+v", audit.Data)
	}
	if _, err := conn.Exec(ctx, `DELETE FROM platform_audit`); err == nil {
		t.Fatal("the console audit trail must be append-only")
	}
}
