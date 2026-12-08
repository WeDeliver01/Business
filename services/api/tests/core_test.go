package tests

import (
	"context"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

type entry struct {
	ID                string  `json:"id"`
	Reference         string  `json:"reference"`
	TotalCents        int64   `json:"total_cents"`
	ReversedByEntryID *string `json:"reversed_by_entry_id"`
	Lines             []struct {
		Debit  int64 `json:"debit_cents"`
		Credit int64 `json:"credit_cents"`
	} `json:"lines"`
}

type apiErr struct {
	Error struct {
		Code    string            `json:"code"`
		Message string            `json:"message"`
		Fields  map[string]string `json:"fields"`
	} `json:"error"`
}

func TestAuthLifecycle(t *testing.T) {
	env := testkit.New(t)
	c := env.Client()
	var e apiErr
	if s := c.Do("POST", "/api/v1/auth/register", map[string]any{"email": "a@b.co.za", "password": "short", "full_name": "A"}, &e); s != 422 || e.Error.Fields["password"] == "" {
		t.Fatalf("weak password accepted: %d %+v", s, e)
	}
	c.Must(201, "POST", "/api/v1/auth/register", map[string]any{"email": "Owner@Example.co.za", "password": "a long enough passphrase", "full_name": "Owner", "accept_terms": true, "acknowledge_privacy": true, "acknowledge_future_services": true}, nil)
	c.Must(200, "GET", "/api/v1/me", nil, nil)
	c.Must(409, "POST", "/api/v1/auth/register", map[string]any{"email": "owner@example.co.za", "password": "a long enough passphrase", "full_name": "Owner", "accept_terms": true, "acknowledge_privacy": true, "acknowledge_future_services": true}, nil)
	c.Must(204, "POST", "/api/v1/auth/logout", nil, nil)
	c.Must(401, "GET", "/api/v1/me", nil, nil)

	// Wrong password five times locks the account.
	for i := 0; i < 5; i++ {
		c.Must(401, "POST", "/api/v1/auth/login", map[string]any{"email": "owner@example.co.za", "password": "wrong password here"}, nil)
	}
	c.Must(429, "POST", "/api/v1/auth/login", map[string]any{"email": "owner@example.co.za", "password": "a long enough passphrase"}, nil)

	// Password reset unlocks and signs out everywhere.
	c.Must(202, "POST", "/api/v1/auth/forgot-password", map[string]any{"email": "owner@example.co.za"}, nil)
	msg, ok := env.Mailer.Last()
	if !ok {
		t.Fatal("no reset email")
	}
	token := msg.Text[strings.Index(msg.Text, "token=")+6:]
	token = strings.Fields(token)[0]
	c.Must(204, "POST", "/api/v1/auth/reset-password", map[string]any{"token": token, "password": "a brand new passphrase"}, nil)
	c.Must(400, "POST", "/api/v1/auth/reset-password", map[string]any{"token": token, "password": "another new passphrase"}, nil)
	c.Must(200, "POST", "/api/v1/auth/login", map[string]any{"email": "owner@example.co.za", "password": "a brand new passphrase"}, nil)
	c.Must(200, "GET", "/api/v1/me", nil, nil)
}

func TestRefreshRotationDetectsReuse(t *testing.T) {
	env := testkit.New(t)
	c := env.Client()
	var res struct {
		Tokens struct {
			AccessToken  string `json:"access_token"`
			RefreshToken string `json:"refresh_token"`
		} `json:"tokens"`
	}
	c.Must(201, "POST", "/api/v1/auth/register?tokens=body", map[string]any{"email": "r@example.co.za", "password": "a long enough passphrase", "full_name": "R", "accept_terms": true, "acknowledge_privacy": true, "acknowledge_future_services": true}, &res)
	first := res.Tokens.RefreshToken
	var next struct {
		Tokens struct {
			RefreshToken string `json:"refresh_token"`
		} `json:"tokens"`
	}
	c.Must(200, "POST", "/api/v1/auth/refresh?tokens=body", map[string]any{"refresh_token": first}, &next)
	if next.Tokens.RefreshToken == first || next.Tokens.RefreshToken == "" {
		t.Fatal("refresh token must rotate")
	}
	// Replaying the old token revokes the session, so the new one dies too.
	c.Must(401, "POST", "/api/v1/auth/refresh", map[string]any{"refresh_token": first}, nil)
	c.Must(401, "POST", "/api/v1/auth/refresh", map[string]any{"refresh_token": next.Tokens.RefreshToken}, nil)
}

func TestCookieWritesNeedCSRFHeader(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Csrf Co", false)
	req, _ := newReq("POST", c.URL("/api/v1/businesses"), `{"legal_name":"X"}`)
	// Raw adds the header; strip it by using a plain client with the same cookies.
	status, _ := c.RawNoCSRF(req)
	if status != 403 {
		t.Fatalf("cookie write without CSRF header: %d", status)
	}
}

func TestBusinessOnboardingSeedsLedger(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Seed Co", true)
	var accts struct{ Data []struct{ Code string } }
	c.Must(200, "GET", c.B("/accounts"), nil, &accts)
	if len(accts.Data) < 50 {
		t.Fatalf("chart of accounts not seeded: %d", len(accts.Data))
	}
	var biz struct {
		Role        string   `json:"role"`
		Permissions []string `json:"permissions"`
	}
	c.Must(200, "GET", c.B("/"), nil, &biz)
	if biz.Role != "owner" || len(biz.Permissions) < 30 {
		t.Fatalf("owner context: %+v", biz)
	}
}

func TestJournalPostingRules(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Ledger Co", true)
	cash, capital, rent := c.Account("1050"), c.Account("3000"), c.Account("6500")

	var e apiErr
	if s := c.Do("POST", c.B("/journal-entries"), map[string]any{"entry_date": "2026-03-01", "description": "bad", "lines": []map[string]any{
		{"account_id": cash, "debit_cents": 1000}, {"account_id": capital, "credit_cents": 999}}}, &e); s != 422 || e.Error.Code != "unbalanced" {
		t.Fatalf("unbalanced entry accepted: %d %+v", s, e)
	}
	if s := c.Do("POST", c.B("/journal-entries"), map[string]any{"entry_date": "2026-03-01", "description": "one", "lines": []map[string]any{
		{"account_id": cash, "debit_cents": 1000, "credit_cents": 1000}, {"account_id": capital, "credit_cents": 0}}}, &e); s != 422 {
		t.Fatalf("two-sided line accepted: %d", s)
	}

	var je entry
	c.Must(201, "POST", c.B("/journal-entries"), map[string]any{"entry_date": "2026-03-01", "description": "Capital introduced", "idempotency_key": "cap-1",
		"lines": []map[string]any{{"account_id": cash, "debit_cents": 500000}, {"account_id": capital, "credit_cents": 500000}}}, &je)
	if je.TotalCents != 500000 || len(je.Lines) != 2 {
		t.Fatalf("entry: %+v", je)
	}
	// Same idempotency key returns the same entry, no duplicate.
	var again entry
	c.Must(201, "POST", c.B("/journal-entries"), map[string]any{"entry_date": "2026-03-01", "description": "Capital introduced", "idempotency_key": "cap-1",
		"lines": []map[string]any{{"account_id": cash, "debit_cents": 500000}, {"account_id": capital, "credit_cents": 500000}}}, &again)
	if again.ID != je.ID {
		t.Fatal("idempotency key created a duplicate entry")
	}

	// Reversal preserves the original and nets to zero.
	var rev entry
	c.Must(201, "POST", c.B("/journal-entries/"+je.ID+"/reverse"), map[string]any{"reason": "captured twice"}, &rev)
	c.Must(409, "POST", c.B("/journal-entries/"+je.ID+"/reverse"), map[string]any{"reason": "again"}, nil)
	var orig entry
	c.Must(200, "GET", c.B("/journal-entries/"+je.ID), nil, &orig)
	if orig.ReversedByEntryID == nil || *orig.ReversedByEntryID != rev.ID || orig.TotalCents != 500000 {
		t.Fatalf("original must be preserved and linked: %+v", orig)
	}
	var ledger struct {
		ClosingCents int64 `json:"closing_balance_cents"`
		Lines        []any `json:"lines"`
	}
	c.Must(200, "GET", c.B("/ledger?account_id="+cash), nil, &ledger)
	if ledger.ClosingCents != 0 || len(ledger.Lines) != 2 {
		t.Fatalf("cash after reversal: %+v", ledger)
	}

	// Closed periods reject posting, in the API and in the database.
	c.Must(201, "POST", c.B("/journal-entries"), map[string]any{"entry_date": "2026-02-10", "description": "Feb rent",
		"lines": []map[string]any{{"account_id": rent, "debit_cents": 100}, {"account_id": cash, "credit_cents": 100}}}, nil)
	c.Must(200, "POST", c.B("/accounting-periods/close"), map[string]any{"month": "2026-02"}, nil)
	if s := c.Do("POST", c.B("/journal-entries"), map[string]any{"entry_date": "2026-02-15", "description": "late",
		"lines": []map[string]any{{"account_id": rent, "debit_cents": 100}, {"account_id": cash, "credit_cents": 100}}}, &e); s != 422 || e.Error.Code != "period_closed" {
		t.Fatalf("posted into closed period: %d %+v", s, e)
	}

	// The database itself refuses to edit or delete posted lines, even for the app role.
	err := env.DB.Tx(context.Background(), scopeOf(t, env, c), func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `UPDATE journal_lines SET debit_cents = debit_cents + 1`)
		return err
	})
	if err == nil || !strings.Contains(err.Error(), "append-only") {
		t.Fatalf("journal lines were editable: %v", err)
	}
	err = env.DB.Tx(context.Background(), scopeOf(t, env, c), func(tx pgx.Tx) error {
		_, err := tx.Exec(context.Background(), `DELETE FROM journal_entries`)
		return err
	})
	if err == nil {
		t.Fatal("journal entries were deletable")
	}
}

func TestControlAccountsNeedDocuments(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Control Co", true)
	var e apiErr
	s := c.Do("POST", c.B("/journal-entries"), map[string]any{"entry_date": "2026-03-01", "description": "x",
		"lines": []map[string]any{{"account_id": c.Account("1100"), "debit_cents": 100}, {"account_id": c.Account("4000"), "credit_cents": 100}}}, &e)
	if s != 422 {
		t.Fatalf("untagged receivable posting accepted: %d", s)
	}
}

func TestOpeningBalancesAutoBalance(t *testing.T) {
	env := testkit.New(t)
	c := env.Signup("Opening Co", true)
	var je entry
	c.Must(201, "POST", c.B("/opening-balances"), map[string]any{"date": "2026-02-28", "lines": []map[string]any{
		{"account_id": c.Account("1050"), "debit_cents": 250000}, {"account_id": c.Account("2600"), "credit_cents": 100000}}}, &je)
	if len(je.Lines) != 3 || je.TotalCents != 250000 {
		t.Fatalf("opening balances: %+v", je)
	}
	c.Must(422, "POST", c.B("/opening-balances"), map[string]any{"date": "2026-02-28", "lines": []map[string]any{
		{"account_id": c.Account("4000"), "credit_cents": 100}}}, nil)
}
