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
	ID          string     `json:"id"`
	Slug        string     `json:"slug"`
	Membership  string     `json:"membership"`
	Access      string     `json:"access"`
	AccessUntil *time.Time `json:"access_until"`
	OwnerEmail  string     `json:"owner_email"`
	Attention   string     `json:"attention"`
	MemberList  []struct {
		Email  string `json:"email"`
		Role   string `json:"role"`
		UserID string `json:"user_id"`
	} `json:"member_list"`
	History []struct {
		Action string `json:"action"`
	} `json:"history"`
}

type consoleUser struct {
	ID            string     `json:"id"`
	Email         string     `json:"email"`
	PlatformAdmin bool       `json:"platform_admin"`
	Owns          int        `json:"owns"`
	Membership    string     `json:"membership"`
	TrialEndsAt   *time.Time `json:"trial_ends_at"`
	OpenInvoice   *string    `json:"open_invoice"`
	Invoices      []struct {
		Status string `json:"status"`
	} `json:"invoices"`
	Payments []struct {
		AmountCents int64 `json:"amount_cents"`
	} `json:"payments"`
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

// The platform console is for platform admins on a second-factor session. It follows memberships
// and access across businesses, records EFT payments and gives support, and opens nothing else:
// an admin is still a stranger to a business's own routes.
func TestPlatformConsole(t *testing.T) {
	env := testkit.New(t)
	ctx := context.Background()
	owner := env.Signup("Karoo Leather", true)
	other := env.Signup("Marula Foods", false)

	admin := env.Client()
	adminEmail := "ops@example.co.za"
	admin.Must(201, "POST", "/api/v1/auth/register", map[string]any{"email": adminEmail, "password": "correct horse battery staple", "full_name": "Platform Ops", "accept_terms": true, "acknowledge_privacy": true, "acknowledge_future_services": true}, nil)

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
	if ov.Counts.Businesses != 2 || ov.Counts.Owners != 2 || ov.Counts.Trialing != 2 || ov.Counts.Users != 3 || ov.Counts.ReadOnly != 0 || ov.OpenInvoices != 0 {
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
	if len(list.Data) != 1 || list.Data[0].ID != owner.Biz || list.Data[0].OwnerEmail != "karoo.leather@example.co.za" ||
		list.Data[0].Membership != "trialing" || list.Data[0].Access != "full" {
		t.Fatalf("search: %+v", list.Data)
	}
	biz := list.Data[0]
	wantCode(t, admin, "GET", "/api/v1/admin/businesses?status=suspended", nil, 400, "invalid_query")

	// The owner asks to pay; the invoice waits on the overview; the admin records the EFT from the
	// payments desk, which is behind the same gate.
	var inv struct {
		ID     string `json:"id"`
		Number string `json:"number"`
	}
	owner.Must(201, "POST", "/api/v1/me/billing/invoices", map[string]any{"kind": "monthly"}, &inv)
	admin.Must(200, "GET", "/api/v1/admin/overview", nil, &ov)
	if ov.OpenInvoices != 1 || ov.OpenInvoicesCents != 9900 || len(ov.AwaitingPayment) != 1 || ov.AwaitingPayment[0].Number != inv.Number {
		t.Fatalf("awaiting payment: %d %v", ov.OpenInvoices, ov.AwaitingPayment)
	}
	wantCode(t, owner, "GET", "/api/v1/admin/billing/invoices", nil, 403, "not_platform_admin")
	admin.Must(201, "POST", "/api/v1/admin/billing/invoices/"+inv.ID+"/payments", map[string]any{"received_on": today(), "amount_cents": 9900, "bank_reference": inv.Number}, nil)
	admin.Must(200, "GET", "/api/v1/admin/overview", nil, &ov)
	if ov.OpenInvoices != 0 || ov.Counts.Monthly != 1 || ov.MonthlyRevenueCents != 9900 || ov.CollectedThisMonthCents != 9900 || len(ov.RecentPayments) != 1 {
		t.Fatalf("after payment: %+v revenue %d collected %d", ov.Counts, ov.MonthlyRevenueCents, ov.CollectedThisMonthCents)
	}
	var ownerUser consoleUser
	var people struct{ Data []consoleUser }
	admin.Must(200, "GET", "/api/v1/admin/users?q=karoo.leather", nil, &people)
	if len(people.Data) != 1 || people.Data[0].Membership != "active" || people.Data[0].Owns != 1 {
		t.Fatalf("owner in people: %+v", people.Data)
	}
	admin.Must(200, "GET", "/api/v1/admin/users/"+people.Data[0].ID, nil, &ownerUser)
	if len(ownerUser.Invoices) != 1 || ownerUser.Invoices[0].Status != "paid" || len(ownerUser.Payments) != 1 {
		t.Fatalf("owner detail: %+v", ownerUser)
	}

	// When an owner's membership ends the business is read-only, and needs attention.
	if _, err := conn.Exec(ctx, `UPDATE memberships SET trial_ends_at = now() - interval '1 day' FROM users u
		WHERE u.id = memberships.user_id AND u.email = 'marula.foods@example.co.za'`); err != nil {
		t.Fatal(err)
	}
	admin.Must(200, "GET", "/api/v1/admin/businesses?status=attention", nil, &list)
	if len(list.Data) != 1 || list.Data[0].ID != other.Biz || list.Data[0].Access != "read_only" || list.Data[0].Attention != "Read-only, membership ended" {
		t.Fatalf("attention: %+v", list.Data)
	}
	admin.Must(200, "GET", "/api/v1/admin/users?status=lapsed", nil, &people)
	if len(people.Data) != 1 || people.Data[0].Email != "marula.foods@example.co.za" {
		t.Fatalf("lapsed people: %+v", people.Data)
	}
	otherID := people.Data[0].ID

	// More time: the trial moves to the end of the chosen day and the business is open again.
	until := time.Now().AddDate(0, 0, 10).In(time.FixedZone("SAST", 7200)).Format(time.DateOnly)
	wantCode(t, admin, "POST", "/api/v1/admin/users/"+otherID+"/trial", map[string]any{"trial_ends_at": "2020-01-01"}, 422, "validation_failed")
	var extended consoleUser
	admin.Must(200, "POST", "/api/v1/admin/users/"+otherID+"/trial", map[string]any{"trial_ends_at": until}, &extended)
	if extended.Membership != "trialing" || extended.TrialEndsAt.In(time.FixedZone("SAST", 7200)).Format(time.DateOnly) != until {
		t.Fatalf("extended trial: %+v", extended)
	}
	other.Must(201, "POST", other.B("/customers"), map[string]any{"name": "Someone"}, nil)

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

	// The business's own audit log shows what support did.
	var logs struct {
		Data []struct{ Action string } `json:"data"`
	}
	owner.Must(200, "GET", owner.B("/audit-logs?limit=50"), nil, &logs)
	seen := map[string]bool{}
	for _, l := range logs.Data {
		seen[l.Action] = true
	}
	for _, a := range []string{"support.member.add", "support.member.invite"} {
		if !seen[a] {
			t.Fatalf("business audit log lacks %s: %v", a, seen)
		}
	}

	// People: unlock, sign out everywhere, never on yourself.
	admin.Must(200, "GET", "/api/v1/admin/users?q=ops@", nil, &people)
	if len(people.Data) != 1 || !people.Data[0].PlatformAdmin {
		t.Fatalf("user search: %+v", people.Data)
	}
	adminID := people.Data[0].ID
	wantCode(t, admin, "POST", "/api/v1/admin/users/"+adminID+"/sign-out", nil, 422, "self")
	wantCode(t, admin, "POST", "/api/v1/admin/users/"+adminID+"/trial", map[string]any{"trial_ends_at": until}, 422, "self")
	admin.Must(200, "POST", "/api/v1/admin/users/"+ownerID+"/unlock", nil, nil)
	admin.Must(200, "POST", "/api/v1/admin/users/"+ownerID+"/sign-out", nil, nil)
	if got := owner.Do("GET", owner.B(""), nil, nil); got != 401 {
		t.Fatalf("signed-out owner: %d, want 401", got)
	}

	// Platform admins are listed in the console and changed only on the command line.
	var admins struct{ Data []console.Admin }
	admin.Must(200, "GET", "/api/v1/admin/admins", nil, &admins)
	if len(admins.Data) != 1 || admins.Data[0].Email != adminEmail {
		t.Fatalf("admins: %+v", admins.Data)
	}
	if got := admin.Do("POST", "/api/v1/admin/admins", map[string]any{"email": "marula.foods@example.co.za"}, nil); got != 405 {
		t.Fatalf("granting from the web: %d, want 405", got)
	}

	var audit struct {
		Data []struct{ Action string } `json:"data"`
	}
	admin.Must(200, "GET", "/api/v1/admin/audit", nil, &audit)
	actions := map[string]bool{}
	for _, a := range audit.Data {
		actions[a.Action] = true
	}
	for _, a := range []string{"admin.grant", "payment.record", "membership.trial", "member.add", "member.invite", "user.unlock", "user.sign_out"} {
		if !actions[a] {
			t.Fatalf("console log lacks %s: %v", a, actions)
		}
	}
	if _, err := conn.Exec(ctx, `DELETE FROM platform_audit`); err == nil {
		t.Fatal("the console audit trail must be append-only")
	}
	if err := console.Revoke(ctx, env.DB, adminEmail); err != nil {
		t.Fatal(err)
	}
	wantCode(t, admin, "GET", "/api/v1/admin/overview", nil, 403, "not_platform_admin")
}
