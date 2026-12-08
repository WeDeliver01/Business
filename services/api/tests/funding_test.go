package tests

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

func interestBody() map[string]any {
	return map[string]any{"requested_amount_cents": 50000000, "funding_type": "business_loan", "funding_purpose": "working_capital",
		"desired_timeframe": "1_to_3_months", "preferred_term_months": 24, "contact_name": "Thandi Mokoena", "contact_email": "thandi@example.co.za",
		"consent_to_keep": true}
}

type interestOut struct {
	ID               string  `json:"id"`
	Reference        string  `json:"reference"`
	Status           string  `json:"status"`
	ReviewPermission bool    `json:"review_permission"`
	SnapshotAt       *string `json:"summary_taken_at"`
	Editable         bool    `json:"editable"`
	Events           []struct {
		Status    string  `json:"status"`
		Note      *string `json:"note"`
		ActorKind string  `json:"actor_kind"`
		ActorName *string `json:"actor_name"`
	} `json:"events"`
}

func reviewLegal(t *testing.T, env *testkit.Env, docType string) {
	t.Helper()
	sql(t, env, `UPDATE legal_documents SET legal_reviewed = true WHERE status = 'published' AND document_type = $1`, docType)
}

// Funding interest: closed until the disclosure is legally reviewed, one open interest per
// business, permissions recorded with it, and the console reads a financial summary only while
// the business allows it.
func TestFundingInterest(t *testing.T) {
	env := testkit.New(t)
	owner := env.Signup("Funding Co", false)
	other := env.Signup("Other Co", false)
	viewer := env.Invite(owner, "Vera Viewer", "viewer")
	admin := consoleAdmin(t, env, "desk@example.co.za")

	var ov struct {
		Stage         string `json:"stage"`
		InterestOpen  bool   `json:"interest_open"`
		Opportunities []any  `json:"opportunities"`
		Disclosure    struct {
			ID string `json:"id"`
		} `json:"disclosure"`
	}
	owner.Must(200, "GET", owner.B("/funding"), nil, &ov)
	if ov.Stage != "coming_soon" || ov.InterestOpen || len(ov.Opportunities) != 0 {
		t.Fatalf("overview before review: %+v", ov)
	}
	wantCode(t, owner, "POST", owner.B("/funding/interests"), interestBody(), 503, "pending_legal_review")
	reviewLegal(t, env, "financial_intelligence_disclosure")
	owner.Must(200, "GET", owner.B("/funding"), nil, &ov)
	if !ov.InterestOpen {
		t.Fatal("interest should open once the disclosure is reviewed")
	}

	// Permission is checked on the server: a viewer may look but not register.
	viewer.Must(200, "GET", owner.B("/funding"), nil, nil)
	wantCode(t, viewer, "POST", owner.B("/funding/interests"), interestBody(), 403, "forbidden")
	// The permission to keep the information is required.
	b := interestBody()
	b["consent_to_keep"] = false
	var e apiErr
	if got := owner.Do("POST", owner.B("/funding/interests"), b, &e); got != 422 || e.Error.Fields["consent_to_keep"] == "" {
		t.Fatalf("without consent: %d %+v", got, e.Error)
	}

	b = interestBody()
	b["funding_updates"] = true
	b["disclosure_document_id"] = ov.Disclosure.ID
	var in interestOut
	owner.Must(201, "POST", owner.B("/funding/interests"), b, &in)
	if !strings.HasPrefix(in.Reference, "FI-") || in.Status != "submitted" || in.ReviewPermission || in.SnapshotAt != nil || !in.Editable || len(in.Events) != 1 {
		t.Fatalf("interest: %+v", in)
	}
	wantCode(t, owner, "POST", owner.B("/funding/interests"), interestBody(), 409, "interest_exists")
	// The confirmation names the reference, never an amount.
	var confirm string
	for _, m := range env.Mailer.Sent {
		if m.To == "thandi@example.co.za" {
			confirm = m.Subject
		}
	}
	if !strings.Contains(confirm, in.Reference) || strings.Contains(confirm, "R") && strings.Contains(confirm, "000") {
		t.Fatalf("confirmation subject: %q", confirm)
	}
	var priv struct {
		Purposes []purposeState `json:"purposes"`
	}
	owner.Must(200, "GET", owner.B("/privacy"), nil, &priv)
	states := map[string]string{}
	for _, p := range priv.Purposes {
		states[p.Code] = p.State
	}
	if states["funding_interest"] != "granted" || states["funding_review"] != "declined" {
		t.Fatalf("business permissions: %v", states)
	}

	// Another business sees nothing of it.
	if got := other.Do("GET", other.B("/funding/interests/"+in.ID), nil, nil); got != 404 {
		t.Fatalf("other business reading the interest: %d", got)
	}
	var otherList struct{ Data []any }
	other.Must(200, "GET", other.B("/funding/interests"), nil, &otherList)
	if len(otherList.Data) != 0 {
		t.Fatal("interest leaked to another business")
	}

	// Without review permission the console sees what was registered, and no summary.
	var detail struct {
		interestOut
		BusinessName string          `json:"business_name"`
		Summary      json.RawMessage `json:"summary"`
		SummaryNote  string          `json:"summary_note"`
	}
	admin.Must(200, "GET", "/api/v1/admin/funding/interests/"+in.ID, nil, &detail)
	if detail.BusinessName == "" || detail.Summary != nil || detail.SummaryNote == "" {
		t.Fatalf("console without permission: %+v", detail)
	}

	// With permission, a summary is taken and the console may read it; each reading is logged.
	owner.Must(200, "PUT", owner.B("/funding/interests/"+in.ID+"/review"), map[string]any{"allow": true}, &in)
	if !in.ReviewPermission || in.SnapshotAt == nil {
		t.Fatalf("after allowing review: %+v", in)
	}
	admin.Must(200, "GET", "/api/v1/admin/funding/interests/"+in.ID, nil, &detail)
	var sum struct {
		Coverage   int    `json:"coverage"`
		Disclaimer string `json:"disclaimer"`
		Categories []any  `json:"categories"`
		Months     any    `json:"months"`
	}
	if err := json.Unmarshal(detail.Summary, &sum); err != nil || len(sum.Categories) != 6 || sum.Disclaimer == "" || sum.Months != nil {
		t.Fatalf("summary: %s", detail.Summary)
	}
	var audit struct {
		Data []struct {
			Action string `json:"action"`
		}
	}
	owner.Must(200, "GET", owner.B("/audit-logs"), nil, &audit)
	seen := false
	for _, a := range audit.Data {
		seen = seen || a.Action == "support.funding.view_summary"
	}
	if !seen {
		t.Fatal("the business should see that the funding team read its summary")
	}

	// Withdrawing the permission from the privacy page deletes the summary at once.
	owner.Must(200, "PUT", owner.B("/privacy/permissions/funding_review"), map[string]any{"granted": false}, nil)
	detail.Summary, detail.SummaryNote = nil, ""
	admin.Must(200, "GET", "/api/v1/admin/funding/interests/"+in.ID, nil, &detail)
	if detail.Summary != nil || detail.ReviewPermission {
		t.Fatal("summary still readable after withdrawal")
	}
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, env.AdminURL)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	var stored *string
	if err := conn.QueryRow(ctx, `SELECT health_snapshot::text FROM funding_interests WHERE id = $1`, in.ID).Scan(&stored); err != nil || stored != nil {
		t.Fatalf("snapshot after withdrawal: %v %v", stored, err)
	}

	// The console moves the status on and the business is told; it cannot withdraw for them.
	wantCode(t, admin, "POST", "/api/v1/admin/funding/interests/"+in.ID+"/status", map[string]any{"status": "awaiting_information"}, 422, "validation_failed")
	admin.Must(200, "POST", "/api/v1/admin/funding/interests/"+in.ID+"/status", map[string]any{"status": "awaiting_information", "note": "Please confirm the term."}, nil)
	wantCode(t, admin, "POST", "/api/v1/admin/funding/interests/"+in.ID+"/status", map[string]any{"status": "withdrawn"}, 422, "validation_failed")
	var notes struct {
		Data []struct {
			Kind  string `json:"kind"`
			Title string `json:"title"`
		}
	}
	owner.Must(200, "GET", owner.B("/notifications"), nil, &notes)
	told := false
	for _, n := range notes.Data {
		told = told || n.Kind == "funding.status" && strings.Contains(n.Title, in.Reference)
	}
	if !told {
		t.Fatalf("owner not notified: %+v", notes.Data)
	}
	// Replying with an update puts it back to submitted.
	upd := interestBody()
	delete(upd, "consent_to_keep")
	upd["preferred_term_months"] = 36
	owner.Must(200, "PATCH", owner.B("/funding/interests/"+in.ID), upd, &in)
	if in.Status != "submitted" {
		t.Fatalf("after update: %s", in.Status)
	}
	admin.Must(200, "POST", "/api/v1/admin/funding/interests/"+in.ID+"/status", map[string]any{"status": "under_review"}, nil)
	wantCode(t, owner, "PATCH", owner.B("/funding/interests/"+in.ID), upd, 409, "not_editable")
	owner.Must(200, "GET", owner.B("/funding/interests/"+in.ID), nil, &in)
	for _, ev := range in.Events {
		if ev.ActorKind == "platform" && (ev.ActorName == nil || *ev.ActorName != "Mind your Business funding team") {
			t.Fatalf("the business should see the team, not the person: %+v", ev)
		}
	}

	// The database refuses any other console change to an interest, whatever the code does.
	var adminID uuid.UUID
	if err := conn.QueryRow(ctx, `SELECT id FROM users WHERE email = 'desk@example.co.za'`).Scan(&adminID); err != nil {
		t.Fatal(err)
	}
	err = env.DB.Tx(ctx, database.Scope{UserID: adminID, PlatformAdmin: true}, func(tx pgx.Tx) error {
		_, err := tx.Exec(ctx, `UPDATE funding_interests SET requested_amount_cents = 1 WHERE id = $1`, in.ID)
		return err
	})
	if err == nil || !strings.Contains(err.Error(), "only change the status") {
		t.Fatalf("console changing the amount: %v", err)
	}
	// Nor can the console read any business's books or assessments.
	err = env.DB.Tx(ctx, database.Scope{UserID: adminID, PlatformAdmin: true}, func(tx pgx.Tx) error {
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM financial_health_assessments`).Scan(&n); err != nil || n != 0 {
			t.Fatalf("console reading assessments: %d %v", n, err)
		}
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM journal_entries`).Scan(&n); err != nil || n != 0 {
			t.Fatalf("console reading journals: %d %v", n, err)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}

	// CSV export, filtered, with formula injection neutralised.
	req, _ := http.NewRequest("GET", admin.URL("/api/v1/admin/funding/interests/export?status=open&funding_type=business_loan"), nil)
	status, raw := admin.Raw(req)
	if status != 200 || !strings.Contains(string(raw), in.Reference) || !strings.HasPrefix(string(raw), "Reference,") {
		t.Fatalf("export: %d %s", status, raw)
	}
	var list struct{ Data []any }
	admin.Must(200, "GET", "/api/v1/admin/funding/interests?min_amount_cents=60000000", nil, &list)
	if len(list.Data) != 0 {
		t.Fatal("amount filter ignored")
	}

	// Withdrawing ends the interest and its permissions.
	owner.Must(200, "POST", owner.B("/funding/interests/"+in.ID+"/withdraw"), map[string]any{}, &in)
	if in.Status != "withdrawn" {
		t.Fatalf("withdrawn: %s", in.Status)
	}
	owner.Must(200, "GET", owner.B("/privacy"), nil, &priv)
	for _, p := range priv.Purposes {
		if p.Code == "funding_interest" && p.State != "withdrawn" {
			t.Fatalf("funding_interest after withdrawal: %s", p.State)
		}
	}
	wantCode(t, admin, "POST", "/api/v1/admin/funding/interests/"+in.ID+"/status", map[string]any{"status": "under_review"}, 409, "interest_withdrawn")
	// A new interest can be registered afterwards.
	owner.Must(201, "POST", owner.B("/funding/interests"), interestBody(), nil)
}

// Providers and opportunities: nothing unverified is published, and losing verification takes
// an opportunity down. Businesses see opportunities only once the marketplace is released.
func TestFundingMarketplaceGuards(t *testing.T) {
	for _, on := range []bool{false, true} {
		env := testkit.NewWith(t, func(c *config.Config) {
			if on {
				c.Features = config.Features{config.FundingMarketplace: true}
			}
		})
		owner := env.Signup("Market Co", false)
		admin := consoleAdmin(t, env, "market@example.co.za")

		var prov struct {
			ID string `json:"id"`
		}
		admin.Must(201, "POST", "/api/v1/admin/funding/providers", map[string]any{"name": "Example Bank", "provider_type": "commercial_bank"}, &prov)
		var opp struct {
			ID     string `json:"id"`
			Status string `json:"status"`
		}
		admin.Must(201, "POST", "/api/v1/admin/funding/opportunities", map[string]any{"provider_id": prov.ID, "title": "Working capital loan",
			"description": "Short-term working capital.", "funding_type": "business_loan", "min_amount_cents": 1000000}, &opp)
		wantCode(t, admin, "POST", "/api/v1/admin/funding/opportunities/"+opp.ID+"/status", map[string]any{"status": "published"}, 409, "provider_unverified")
		wantCode(t, admin, "POST", "/api/v1/admin/funding/providers/"+prov.ID+"/verify", map[string]any{"regulatory_status": "NCR registered"}, 422, "validation_failed")
		admin.Must(200, "POST", "/api/v1/admin/funding/providers/"+prov.ID+"/verify", map[string]any{"regulatory_status": "NCR registered credit provider", "regulatory_reference": "NCRCP0000"}, nil)
		admin.Must(200, "POST", "/api/v1/admin/funding/opportunities/"+opp.ID+"/status", map[string]any{"status": "published"}, &opp)

		var list struct {
			Data []struct {
				Title string `json:"title"`
			}
		}
		if !on {
			wantCode(t, owner, "GET", owner.B("/funding/opportunities"), nil, 403, "feature_disabled")
		} else {
			owner.Must(200, "GET", owner.B("/funding/opportunities"), nil, &list)
			if len(list.Data) != 1 {
				t.Fatalf("published opportunities: %+v", list.Data)
			}
		}

		admin.Must(200, "POST", "/api/v1/admin/funding/providers/"+prov.ID+"/suspend", map[string]any{"reason": "Licence lapsed"}, nil)
		admin.Must(200, "GET", "/api/v1/admin/funding/opportunities", nil, &list)
		var all struct {
			Data []struct {
				Status string `json:"status"`
			}
		}
		admin.Must(200, "GET", "/api/v1/admin/funding/opportunities", nil, &all)
		if all.Data[0].Status != "awaiting_verification" {
			t.Fatalf("after suspension: %s", all.Data[0].Status)
		}
		if on {
			owner.Must(200, "GET", owner.B("/funding/opportunities"), nil, &list)
			if len(list.Data) != 0 {
				t.Fatal("suspended provider's opportunity still listed")
			}
		}
		// Not even the database lets an unverified opportunity be published.
		err := env.DB.Tx(context.Background(), database.Scope{PlatformAdmin: true}, func(tx pgx.Tx) error {
			_, err := tx.Exec(context.Background(), `UPDATE funding_opportunities SET status = 'published' WHERE id = $1`, opp.ID)
			return err
		})
		if err == nil || !strings.Contains(err.Error(), "verified provider") {
			t.Fatalf("publishing past the guard: %v", err)
		}
	}
}

// The disclosure gate: nothing leaves without a current, specific authorisation for the
// categories asked for, to a verified and approved recipient. Every refusal is logged.
func TestDisclosureGate(t *testing.T) {
	off := testkit.New(t)
	o := off.Signup("Closed Co", false)
	wantCode(t, o, "POST", o.B("/funding/authorisations"), map[string]any{"recipient_id": uuid.NewString(), "data_categories": []string{"business_profile"},
		"expires_in_days": 30, "notice_document_id": uuid.NewString(), "confirm": true}, 403, "feature_disabled")
	wantCode(t, o, "GET", o.B("/funding/recipients"), nil, 403, "feature_disabled")

	env := testkit.NewWith(t, func(c *config.Config) { c.Features = config.Features{config.ThirdPartySharing: true} })
	owner := env.Signup("Share Co", true)
	march(t, owner)
	other := env.Signup("Bystander Co", false)
	a1 := consoleAdmin(t, env, "a1@example.co.za")
	a2 := consoleAdmin(t, env, "a2@example.co.za")

	var prov struct {
		ID            string `json:"id"`
		SharingStatus string `json:"sharing_status"`
	}
	a1.Must(201, "POST", "/api/v1/admin/funding/providers", map[string]any{"name": "Example DFI", "provider_type": "development_finance_institution"}, &prov)
	wantCode(t, a1, "POST", "/api/v1/admin/funding/providers/"+prov.ID+"/sharing", map[string]any{"action": "request"}, 409, "not_verified")
	a1.Must(200, "POST", "/api/v1/admin/funding/providers/"+prov.ID+"/verify", map[string]any{"regulatory_status": "FSP", "regulatory_reference": "FSP 0000"}, nil)
	a1.Must(200, "POST", "/api/v1/admin/funding/providers/"+prov.ID+"/sharing", map[string]any{"action": "request"}, nil)
	wantCode(t, a1, "POST", "/api/v1/admin/funding/providers/"+prov.ID+"/sharing", map[string]any{"action": "approve"}, 403, "same_approver")
	a2.Must(200, "POST", "/api/v1/admin/funding/providers/"+prov.ID+"/sharing", map[string]any{"action": "approve"}, &prov)
	if prov.SharingStatus != "approved" {
		t.Fatalf("sharing: %s", prov.SharingStatus)
	}

	var notice struct {
		ID string `json:"id"`
	}
	owner.Must(200, "GET", "/api/v1/legal/funding_application_authorisation", nil, &notice)
	auth := map[string]any{"recipient_id": prov.ID, "data_categories": []string{"business_profile", "financial_health"}, "expires_in_days": 30,
		"notice_document_id": notice.ID, "confirm": true}
	wantCode(t, owner, "POST", owner.B("/funding/authorisations"), auth, 503, "pending_legal_review")
	reviewLegal(t, env, "funding_application_authorisation")
	var au struct {
		ID    string `json:"id"`
		State string `json:"state"`
	}
	owner.Must(201, "POST", owner.B("/funding/authorisations"), auth, &au)
	if au.State != "active" {
		t.Fatalf("authorisation: %+v", au)
	}

	// A category the authorisation does not name is refused, and the refusal is logged.
	wantCode(t, owner, "POST", owner.B("/funding/authorisations/"+au.ID+"/disclose"), map[string]any{"data_categories": []string{"financial_statements"}}, 403, "category_not_authorised")

	var d struct {
		Log struct {
			Outcome       string `json:"outcome"`
			PackageSHA256 string `json:"package_sha256"`
			SchemaVersion string `json:"schema_version"`
			Method        string `json:"transfer_method"`
		} `json:"log"`
		Package json.RawMessage `json:"package"`
	}
	owner.Must(201, "POST", owner.B("/funding/authorisations/"+au.ID+"/disclose"), map[string]any{}, &d)
	h := sha256.Sum256(d.Package)
	if d.Log.Outcome != "succeeded" || d.Log.SchemaVersion != "myb.financial-package/1" || d.Log.Method != "document" || hex.EncodeToString(h[:]) != d.Log.PackageSHA256 {
		t.Fatalf("disclosure: %+v (hash of package %x)", d.Log, h)
	}
	var pkg map[string]json.RawMessage
	if err := json.Unmarshal(d.Package, &pkg); err != nil {
		t.Fatal(err)
	}
	if pkg["business_profile"] == nil || pkg["financial_health"] == nil || pkg["financial_statements"] != nil || pkg["cash_flow"] != nil {
		t.Fatalf("package holds more or less than authorised: %v", keys(pkg))
	}

	// Another business cannot use the authorisation.
	if got := other.Do("POST", other.B("/funding/authorisations/"+au.ID+"/disclose"), map[string]any{}, nil); got != 403 && got != 404 {
		t.Fatalf("another business disclosing: %d", got)
	}

	// Withdrawn: refused and logged.
	owner.Must(200, "POST", owner.B("/funding/authorisations/"+au.ID+"/withdraw"), map[string]any{}, nil)
	wantCode(t, owner, "POST", owner.B("/funding/authorisations/"+au.ID+"/disclose"), map[string]any{}, 409, "authorisation_withdrawn")

	// Expired: refused.
	var bizID, userID string
	ctx := context.Background()
	conn, err := pgx.Connect(ctx, env.AdminURL)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close(ctx)
	if err := conn.QueryRow(ctx, `SELECT business_id::text, authorised_by::text FROM data_sharing_authorisations WHERE id = $1`, au.ID).Scan(&bizID, &userID); err != nil {
		t.Fatal(err)
	}
	var expired string
	if err := conn.QueryRow(ctx, `INSERT INTO data_sharing_authorisations (business_id, authorised_by, recipient_id, data_categories, purpose, notice_document_id, authorised_at, expires_at)
		VALUES ($1,$2,$3,'{business_profile}','funding_assessment',$4, now() - interval '40 days', now() - interval '1 day') RETURNING id::text`,
		bizID, userID, prov.ID, notice.ID).Scan(&expired); err != nil {
		t.Fatal(err)
	}
	wantCode(t, owner, "POST", owner.B("/funding/authorisations/"+expired+"/disclose"), map[string]any{}, 409, "authorisation_expired")

	// A recipient that loses verification can no longer receive, under a live authorisation.
	owner.Must(201, "POST", owner.B("/funding/authorisations"), auth, &au)
	a1.Must(200, "POST", "/api/v1/admin/funding/providers/"+prov.ID+"/suspend", map[string]any{"reason": "Under review"}, nil)
	wantCode(t, owner, "POST", owner.B("/funding/authorisations/"+au.ID+"/disclose"), map[string]any{}, 409, "recipient_unavailable")

	var logs struct {
		Data []struct {
			Outcome string  `json:"outcome"`
			Reason  *string `json:"reason"`
		}
	}
	owner.Must(200, "GET", owner.B("/funding/disclosures"), nil, &logs)
	outcomes := []string{}
	for _, l := range logs.Data {
		outcomes = append(outcomes, l.Outcome)
	}
	if strings.Join(outcomes, ",") != "rejected,rejected,rejected,succeeded,rejected" {
		t.Fatalf("disclosure log (newest first): %v", outcomes)
	}
	var otherLogs struct{ Data []any }
	other.Must(200, "GET", other.B("/funding/disclosures"), nil, &otherLogs)
	if len(otherLogs.Data) != 0 {
		t.Fatal("disclosure logs leaked")
	}
	a1.Must(200, "GET", "/api/v1/admin/funding/disclosures", nil, &otherLogs)
	if len(otherLogs.Data) != 5 {
		t.Fatalf("console disclosure log: %d", len(otherLogs.Data))
	}

	// Withdrawing the business's sharing permission withdraws every authorisation.
	a1.Must(200, "POST", "/api/v1/admin/funding/providers/"+prov.ID+"/verify", map[string]any{"regulatory_status": "FSP", "regulatory_reference": "FSP 0000"}, nil)
	owner.Must(200, "PUT", owner.B("/privacy/permissions/third_party_disclosure"), map[string]any{"granted": false}, nil)
	var auths struct {
		Data []struct {
			State string `json:"state"`
		}
	}
	owner.Must(200, "GET", owner.B("/funding/authorisations"), nil, &auths)
	for _, a := range auths.Data {
		if a.State == "active" {
			t.Fatal("an authorisation survived withdrawal of the permission")
		}
	}

	// The preview shows the business what a package holds without disclosing anything.
	req, _ := http.NewRequest("GET", owner.URL(owner.B("/funding/package-preview?categories=cash_flow")), nil)
	status, raw := owner.Raw(req)
	if status != 200 || !strings.Contains(string(raw), `"cash_flow"`) || strings.Contains(string(raw), `"business_profile"`) {
		t.Fatalf("preview: %d %s", status, raw)
	}
	_ = io.Discard
}

func keys(m map[string]json.RawMessage) []string {
	out := []string{}
	for k := range m {
		out = append(out, k)
	}
	return out
}
