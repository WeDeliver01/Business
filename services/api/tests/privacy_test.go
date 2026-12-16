package tests

import (
	"context"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/console"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

type purposeState struct {
	Code       string  `json:"code"`
	State      string  `json:"state"`
	LastStatus *string `json:"last_status"`
	Changeable bool    `json:"changeable"`
}

type accountPrivacy struct {
	Purposes []purposeState `json:"purposes"`
	Pending  []struct {
		ID           string `json:"id"`
		DocumentType string `json:"document_type"`
		Version      string `json:"version"`
	} `json:"pending"`
}

func (a accountPrivacy) state(code string) string {
	for _, p := range a.Purposes {
		if p.Code == code {
			return p.State
		}
	}
	return "missing"
}

type permRecord struct {
	PurposeCode      string  `json:"purpose_code"`
	Status           string  `json:"status"`
	CollectionMethod string  `json:"collection_method"`
	DocumentVersion  *string `json:"document_version"`
}

// consoleAdmin registers a platform admin with two-factor on, ready for the console.
func consoleAdmin(t *testing.T, env *testkit.Env, email string) *testkit.Client {
	t.Helper()
	c := env.Client()
	c.Must(201, "POST", "/api/v1/auth/register", map[string]any{"email": email, "password": "correct horse battery staple", "full_name": "Ops " + email,
		"accept_terms": true, "acknowledge_privacy": true, "acknowledge_future_services": true}, nil)
	if err := console.Grant(context.Background(), env.DB, email); err != nil {
		t.Fatal(err)
	}
	enableMFA(t, c)
	return c
}

// sql runs statements as the database owner, outside the application's policies.
func sql(t *testing.T, env *testkit.Env, q string, args ...any) {
	t.Helper()
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, env.AdminURL)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	if _, err := conn.Exec(ctx, q, args...); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
}

// Registration records each acknowledgement against the version shown, and marketing as a
// separate, optional choice. Nothing is pre-ticked: an account cannot be opened without them.
func TestRegistrationRecordsAcknowledgements(t *testing.T) {
	env := testkit.New(t)
	c := env.Client()
	var e apiErr
	if got := c.Do("POST", "/api/v1/auth/register", map[string]any{"email": "no-ack@example.co.za", "password": "correct horse battery staple",
		"full_name": "No Ack", "accept_terms": true}, &e); got != 422 || e.Error.Fields["acknowledge_privacy"] == "" || e.Error.Fields["acknowledge_future_services"] == "" {
		t.Fatalf("register without acknowledgements: %d %+v", got, e.Error)
	}

	var legal struct {
		Documents []struct {
			ID           string `json:"id"`
			DocumentType string `json:"document_type"`
		} `json:"documents"`
	}
	c.Must(200, "GET", "/api/v1/legal", nil, &legal)
	if len(legal.Documents) != 7 {
		t.Fatalf("legal index: %d documents", len(legal.Documents))
	}
	var doc struct {
		Content  string `json:"content"`
		Versions []any  `json:"versions"`
	}
	c.Must(200, "GET", "/api/v1/legal/privacy_policy", nil, &doc)
	// 1.0 as first published, and 1.1 from the rename to Mind my Business (migration 00010).
	if doc.Content == "" || strings.Contains(doc.Content, "{{") || len(doc.Versions) != 2 {
		t.Fatalf("privacy policy not rendered: %d versions", len(doc.Versions))
	}
	if !strings.Contains(doc.Content, "Mind my Business") || strings.Contains(doc.Content, "Mind your Business") {
		t.Fatal("privacy policy still names the platform Mind your Business")
	}
	// A stale version id is refused: the person must accept what is in force.
	if got := c.Do("POST", "/api/v1/auth/register", map[string]any{"email": "stale@example.co.za", "password": "correct horse battery staple",
		"full_name": "Stale", "accept_terms": true, "acknowledge_privacy": true, "acknowledge_future_services": true,
		"document_ids": []string{"7f0b2b8e-0000-4000-8000-000000000000"}}, &e); got != 409 || e.Error.Code != "document_changed" {
		t.Fatalf("stale document ids: %d %q", got, e.Error.Code)
	}

	c.Must(201, "POST", "/api/v1/auth/register", map[string]any{"email": "thandi@example.co.za", "password": "correct horse battery staple",
		"full_name": "Thandi", "accept_terms": true, "acknowledge_privacy": true, "acknowledge_future_services": true, "marketing_opt_in": false}, nil)
	var me accountPrivacy
	c.Must(200, "GET", "/api/v1/me/privacy", nil, &me)
	for _, code := range []string{"terms_acceptance", "privacy_notice", "future_services_disclosure"} {
		if me.state(code) != "acknowledged" {
			t.Fatalf("%s: %s", code, me.state(code))
		}
	}
	if me.state("marketing") != "declined" || len(me.Pending) != 0 {
		t.Fatalf("marketing %s, pending %d", me.state("marketing"), len(me.Pending))
	}
	var recs struct{ Data []permRecord }
	c.Must(200, "GET", "/api/v1/me/privacy/records", nil, &recs)
	if len(recs.Data) != 4 {
		t.Fatalf("records: %+v", recs.Data)
	}
	for _, r := range recs.Data {
		if r.CollectionMethod != "registration" || (r.PurposeCode != "marketing" && (r.DocumentVersion == nil || *r.DocumentVersion != "1.1")) {
			t.Fatalf("record: %+v", r)
		}
	}

	// Opting in and out again appends; history is never rewritten.
	c.Must(200, "PUT", "/api/v1/me/privacy/permissions/marketing", map[string]any{"granted": true}, nil)
	c.Must(200, "PUT", "/api/v1/me/privacy/permissions/marketing", map[string]any{"granted": false}, nil)
	c.Must(200, "GET", "/api/v1/me/privacy/records", nil, &recs)
	statuses := []string{}
	for _, r := range recs.Data {
		if r.PurposeCode == "marketing" {
			statuses = append(statuses, r.Status)
		}
	}
	if strings.Join(statuses, ",") != "withdrawn,granted,declined" {
		t.Fatalf("marketing history (newest first): %v", statuses)
	}
	c.Must(200, "GET", "/api/v1/me/privacy", nil, &me)
	if me.state("marketing") != "withdrawn" {
		t.Fatalf("marketing: %s", me.state("marketing"))
	}
	// Required acknowledgements cannot be switched off.
	wantCode(t, c, "PUT", "/api/v1/me/privacy/permissions/terms_acceptance", map[string]any{"granted": false}, 422, "not_optional")
	// Funding permissions are given on the Funding page, never from a switch.
	owner := env.Signup("Switch Co", false)
	wantCode(t, owner, "PUT", owner.B("/privacy/permissions/funding_review"), map[string]any{"granted": true}, 422, "given_where_used")

	// Not even the database owner can rewrite or delete the evidence.
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, env.AdminURL)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	for _, q := range []string{`UPDATE permission_records SET status = 'granted'`, `DELETE FROM permission_records`} {
		if _, err := conn.Exec(ctx, q); err == nil || !strings.Contains(err.Error(), "append-only") {
			t.Fatalf("%s: %v", q, err)
		}
	}
}

// A material change to a document asks everyone to acknowledge it, and consent-based processing
// that depends on it waits until they do. Publishing needs the legal review flag.
func TestMaterialPolicyUpdateWaitsForAcknowledgement(t *testing.T) {
	env := testkit.New(t)
	owner := env.Signup("Policy Co", false)
	admin := consoleAdmin(t, env, "io@example.co.za")

	body := map[string]any{"document_type": "financial_intelligence_disclosure", "version": "2.0", "title": "Financial Intelligence and Funding Services Disclosure",
		"summary": "Adds a named funding team.", "content": strings.Repeat("Updated disclosure wording for testing. ", 4), "material": true}
	var draft struct {
		ID string `json:"id"`
	}
	admin.Must(201, "POST", "/api/v1/admin/governance/documents", body, &draft)
	wantCode(t, admin, "POST", "/api/v1/admin/governance/documents/"+draft.ID+"/publish", map[string]any{}, 422, "legal_review_required")
	body["legal_reviewed"] = true
	admin.Must(200, "PATCH", "/api/v1/admin/governance/documents/"+draft.ID, body, nil)
	admin.Must(200, "POST", "/api/v1/admin/governance/documents/"+draft.ID+"/publish", map[string]any{}, nil)
	// Published wording is fixed.
	wantCode(t, admin, "PATCH", "/api/v1/admin/governance/documents/"+draft.ID, body, 409, "not_draft")

	var me accountPrivacy
	owner.Must(200, "GET", "/api/v1/me/privacy", nil, &me)
	if me.state("future_services_disclosure") != "superseded" || len(me.Pending) != 1 || me.Pending[0].Version != "2.0" {
		t.Fatalf("after a material update: %s, pending %+v", me.state("future_services_disclosure"), me.Pending)
	}
	// /me carries the count, so the app shell shows the banner without another request.
	var shell struct {
		Pending  int             `json:"policy_updates_pending"`
		Features map[string]bool `json:"features"`
	}
	owner.Must(200, "GET", "/api/v1/me", nil, &shell)
	if shell.Pending != 1 || shell.Features["funding_marketplace"] {
		t.Fatalf("/me after a material update: %+v", shell)
	}
	// The interest form depends on the disclosure: refused until it is acknowledged.
	wantCode(t, owner, "POST", owner.B("/funding/interests"), interestBody(), 409, "acknowledgement_required")
	owner.Must(200, "POST", "/api/v1/me/privacy/acknowledge", map[string]any{"document_ids": []string{me.Pending[0].ID}}, &me)
	if me.state("future_services_disclosure") != "acknowledged" || len(me.Pending) != 0 {
		t.Fatalf("after acknowledging: %s", me.state("future_services_disclosure"))
	}
	owner.Must(200, "GET", "/api/v1/me", nil, &shell)
	if shell.Pending != 0 {
		t.Fatalf("/me after acknowledging: %+v", shell)
	}
	owner.Must(201, "POST", owner.B("/funding/interests"), interestBody(), nil)

	// The Information Officer can see the evidence for a person.
	var ev struct {
		Records []permRecord `json:"records"`
	}
	admin.Must(200, "GET", "/api/v1/admin/governance/consents?email=policy.co@example.co.za", nil, &ev)
	codes := map[string]bool{}
	for _, r := range ev.Records {
		codes[r.PurposeCode+"/"+r.Status] = true
	}
	if !codes["funding_interest/granted"] || !codes["future_services_disclosure/granted"] {
		t.Fatalf("evidence: %+v", ev.Records)
	}
}

// Privacy requests get a reference and a due date, and reach the Information Officer.
func TestPrivacyRequest(t *testing.T) {
	env := testkit.NewWith(t, func(c *config.Config) { c.PrivacyEmail = "io@operator.example" })
	owner := env.Signup("Request Co", false)
	var req struct {
		Reference string `json:"reference"`
		Status    string `json:"status"`
	}
	owner.Must(201, "POST", "/api/v1/me/privacy/requests", map[string]any{"kind": "access", "detail": "Please send me a copy of my information."}, &req)
	if !strings.HasPrefix(req.Reference, "PR-") || req.Status != "received" {
		t.Fatalf("request: %+v", req)
	}
	sent := map[string]string{}
	for _, m := range env.Mailer.Sent {
		sent[m.To] = m.Subject
	}
	if !strings.Contains(sent["io@operator.example"], req.Reference) {
		t.Fatalf("information officer not told: %v", sent)
	}
}
