package tests

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/billing"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/testkit"
)

type membershipOut struct {
	Status        string      `json:"status"`
	TrialEndsAt   time.Time   `json:"trial_ends_at"`
	PaidThrough   *time.Time  `json:"paid_through"`
	LifetimeSince *time.Time  `json:"lifetime_since"`
	AccessUntil   *time.Time  `json:"access_until"`
	DaysLeft      *int        `json:"days_left"`
	MonthlyPrice  int64       `json:"monthly_price_cents"`
	LifetimePrice int64       `json:"lifetime_price_cents"`
	OpenInvoice   *invoiceOut `json:"open_invoice"`
	PayTo         *struct {
		AccountNumber string `json:"account_number"`
	} `json:"pay_to"`
	OwnedBusinesses int  `json:"owned_businesses"`
	PlatformAdmin   bool `json:"platform_admin"`
}

type invoiceOut struct {
	ID          string     `json:"id"`
	Number      string     `json:"number"`
	Reference   string     `json:"reference"`
	Kind        string     `json:"kind"`
	TotalCents  int64      `json:"total_cents"`
	VATCents    int64      `json:"vat_cents"`
	Status      string     `json:"status"`
	TaxInvoice  bool       `json:"tax_invoice"`
	BillToName  string     `json:"bill_to_name"`
	PeriodStart *time.Time `json:"period_start"`
	PeriodEnd   *time.Time `json:"period_end"`
	Seller      struct {
		AccountNumber string `json:"account_number"`
	} `json:"seller"`
	Payment *struct {
		AmountCents int64  `json:"amount_cents"`
		ReceivedOn  string `json:"received_on"`
	} `json:"payment"`
}

func sqlExec(t *testing.T, env *testkit.Env, sql string, args ...any) {
	t.Helper()
	c, err := pgx.Connect(context.Background(), env.AdminURL)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close(context.Background())
	if _, err := c.Exec(context.Background(), sql, args...); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

func makeAdmin(t *testing.T, env *testkit.Env, name string) *testkit.Client {
	t.Helper()
	a := env.Client()
	email := strings.ToLower(strings.ReplaceAll(name, " ", ".")) + "@example.co.za"
	a.Must(201, "POST", "/api/v1/auth/register", map[string]any{"email": email, "password": "correct horse battery staple", "full_name": name, "accept_terms": true, "acknowledge_privacy": true, "acknowledge_future_services": true}, nil)
	sqlExec(t, env, `UPDATE users SET platform_admin = true WHERE email = $1`, email)
	enableMFA(t, a) // the payments desk is in the platform console, which needs two-step sign-in
	return a
}

func today() string { return time.Now().In(time.FixedZone("SAST", 2*3600)).Format(time.DateOnly) }

// A new account has a 14-day trial; pressing pay issues one EFT invoice with a reference, and
// pressing it again returns the same invoice. Recording the EFT extends the membership by a
// month from the end of the trial.
func TestMembershipTrialInvoiceAndPayment(t *testing.T) {
	env := testkit.New(t)
	owner := env.Signup("Fynbos Bakery", false)
	admin := makeAdmin(t, env, "Platform Admin")

	var m membershipOut
	owner.Must(200, "GET", "/api/v1/me/membership", nil, &m)
	if m.Status != billing.Trialing || m.DaysLeft == nil || *m.DaysLeft != 14 || m.OwnedBusinesses != 1 {
		t.Fatalf("new account: %+v", m)
	}
	if m.MonthlyPrice != 9900 || m.LifetimePrice != 199900 {
		t.Fatalf("prices: %d %d", m.MonthlyPrice, m.LifetimePrice)
	}
	if d := time.Until(m.TrialEndsAt); d < 13*24*time.Hour || d > 14*24*time.Hour {
		t.Fatalf("trial ends in %s", d)
	}
	if m.PayTo != nil {
		t.Fatalf("bank details are not configured in tests, so none should be shown: %+v", m.PayTo)
	}

	var inv invoiceOut
	owner.Must(201, "POST", "/api/v1/me/billing/invoices", map[string]any{"kind": "monthly"}, &inv)
	if inv.Status != "awaiting_payment" || inv.TotalCents != 9900 || inv.VATCents != 0 || inv.TaxInvoice || !strings.HasPrefix(inv.Reference, "MYB") || inv.Reference != inv.Number {
		t.Fatalf("issued: %+v", inv)
	}
	if inv.BillToName != "Fynbos Bakery" {
		t.Fatalf("bill to %q", inv.BillToName)
	}
	if msg, ok := env.Mailer.Last(); !ok || !strings.Contains(msg.Subject, inv.Number) || !strings.Contains(msg.Text, "not set up yet") {
		t.Fatalf("invoice email: %+v", msg)
	}
	var again invoiceOut
	owner.Must(201, "POST", "/api/v1/me/billing/invoices", map[string]any{"kind": "monthly"}, &again)
	if again.ID != inv.ID {
		t.Fatalf("pressing pay twice issued a second invoice: %s then %s", inv.Number, again.Number)
	}
	owner.Must(200, "GET", "/api/v1/me/membership", nil, &m)
	if m.OpenInvoice == nil || m.OpenInvoice.ID != inv.ID {
		t.Fatalf("open invoice: %+v", m.OpenInvoice)
	}
	owner.Must(422, "POST", "/api/v1/me/billing/invoices", map[string]any{"kind": "quarterly"}, nil)

	// Only an administrator records payments, and only for the full amount.
	owner.Must(403, "POST", "/api/v1/admin/billing/invoices/"+inv.ID+"/payments", map[string]any{"received_on": today(), "amount_cents": 9900}, nil)
	owner.Must(403, "GET", "/api/v1/admin/billing/invoices", nil, nil)
	admin.Must(422, "POST", "/api/v1/admin/billing/invoices/"+inv.ID+"/payments", map[string]any{"received_on": today(), "amount_cents": 5000}, nil)
	admin.Must(422, "POST", "/api/v1/admin/billing/invoices/"+inv.ID+"/payments", map[string]any{"amount_cents": 9900}, nil)

	var list struct{ Data []invoiceOut }
	admin.Must(200, "GET", "/api/v1/admin/billing/invoices?status=awaiting_payment", nil, &list)
	if len(list.Data) != 1 || list.Data[0].ID != inv.ID {
		t.Fatalf("awaiting: %+v", list.Data)
	}

	var paid invoiceOut
	admin.Must(201, "POST", "/api/v1/admin/billing/invoices/"+inv.ID+"/payments",
		map[string]any{"received_on": today(), "amount_cents": 9900, "bank_reference": " FNB 123 "}, &paid)
	if paid.Status != "paid" || paid.Payment == nil || paid.Payment.AmountCents != 9900 || paid.PeriodStart == nil || paid.PeriodEnd == nil {
		t.Fatalf("paid: %+v", paid)
	}
	// Paid during the trial, the month starts when the trial ends.
	if !paid.PeriodStart.Equal(m.TrialEndsAt) {
		t.Fatalf("period starts %s, trial ends %s", paid.PeriodStart, m.TrialEndsAt)
	}
	admin.Must(409, "POST", "/api/v1/admin/billing/invoices/"+inv.ID+"/payments", map[string]any{"received_on": today(), "amount_cents": 9900}, nil)
	if msg, _ := env.Mailer.Last(); !strings.Contains(msg.Subject, "Payment received") {
		t.Fatalf("receipt email: %+v", msg)
	}

	owner.Must(200, "GET", "/api/v1/me/membership", nil, &m)
	if m.Status != billing.Active || m.PaidThrough == nil || !m.PaidThrough.Equal(*paid.PeriodEnd) || m.OpenInvoice != nil {
		t.Fatalf("after payment: %+v", m)
	}
	var pays struct {
		Data []struct {
			InvoiceNumber string  `json:"invoice_number"`
			AmountCents   int64   `json:"amount_cents"`
			Method        string  `json:"method"`
			BankReference *string `json:"bank_reference"`
		}
	}
	owner.Must(200, "GET", "/api/v1/me/billing/payments", nil, &pays)
	if len(pays.Data) != 1 || pays.Data[0].InvoiceNumber != inv.Number || pays.Data[0].Method != "eft" || *pays.Data[0].BankReference != "FNB 123" {
		t.Fatalf("payments: %+v", pays.Data)
	}

	// A second month runs on from the first.
	var second invoiceOut
	owner.Must(201, "POST", "/api/v1/me/billing/invoices", map[string]any{"kind": "monthly"}, &second)
	if second.ID == inv.ID {
		t.Fatal("a paid invoice was handed out again")
	}
	admin.Must(201, "POST", "/api/v1/admin/billing/invoices/"+second.ID+"/payments", map[string]any{"received_on": today(), "amount_cents": 9900}, &second)
	if !second.PeriodStart.Equal(*paid.PeriodEnd) {
		t.Fatalf("second month starts %s, first ends %s", second.PeriodStart, paid.PeriodEnd)
	}

	// Payments are a permanent record.
	c, err := pgx.Connect(context.Background(), env.AdminURL)
	if err != nil {
		t.Fatal(err)
	}
	defer c.Close(context.Background())
	if _, err := c.Exec(context.Background(), `DELETE FROM membership_payments`); err == nil {
		t.Fatal("a membership payment could be deleted")
	}
}

// Invoices belong to the person: someone else's answers 404 and cannot be cancelled.
func TestMembershipInvoicesArePrivate(t *testing.T) {
	env := testkit.New(t)
	a := env.Signup("Klein Karoo Olives", false)
	b := env.Signup("Overberg Honey", false)
	var inv invoiceOut
	a.Must(201, "POST", "/api/v1/me/billing/invoices", map[string]any{"kind": "lifetime"}, &inv)
	b.Must(404, "GET", "/api/v1/me/billing/invoices/"+inv.ID, nil, nil)
	b.Must(404, "POST", "/api/v1/me/billing/invoices/"+inv.ID+"/cancel", nil, nil)
	var list struct{ Data []invoiceOut }
	b.Must(200, "GET", "/api/v1/me/billing/invoices", nil, &list)
	if len(list.Data) != 0 {
		t.Fatalf("b sees %d invoices", len(list.Data))
	}

	// Choosing the other option replaces the waiting invoice; cancelling withdraws it.
	var monthly invoiceOut
	a.Must(201, "POST", "/api/v1/me/billing/invoices", map[string]any{"kind": "monthly"}, &monthly)
	a.Must(200, "GET", "/api/v1/me/billing/invoices", nil, &list)
	if len(list.Data) != 2 || list.Data[0].ID != monthly.ID || list.Data[1].Status != "cancelled" {
		t.Fatalf("after switching: %+v", list.Data)
	}
	var cancelled invoiceOut
	a.Must(200, "POST", "/api/v1/me/billing/invoices/"+monthly.ID+"/cancel", nil, &cancelled)
	if cancelled.Status != "cancelled" {
		t.Fatalf("cancel: %+v", cancelled)
	}
	a.Must(409, "POST", "/api/v1/me/billing/invoices/"+monthly.ID+"/cancel", nil, nil)
}

// When no owner is a member the business is read-only: reads work, changes answer 402, the
// interface is told so, and invited members are covered by the owner. Paying restores it.
func TestLapsedMembershipMakesBusinessReadOnly(t *testing.T) {
	env := testkit.New(t)
	owner := env.Signup("Cederberg Tea", false)
	staff := env.Invite(owner, "Tea Taster", "finance_manager")
	admin := makeAdmin(t, env, "Billing Desk")

	customer := map[string]any{"name": "Wupperthal Co-op"}
	staff.Must(201, "POST", staff.B("/customers"), customer, nil)

	// The staff member's own trial does not matter; the owner's lapses.
	sqlExec(t, env, `UPDATE memberships SET trial_ends_at = now() - interval '1 day'
		WHERE user_id = (SELECT id FROM users WHERE email = 'cederberg.tea@example.co.za')`)

	var m membershipOut
	owner.Must(200, "GET", "/api/v1/me/membership", nil, &m)
	if m.Status != billing.Lapsed || m.DaysLeft != nil || m.AccessUntil == nil {
		t.Fatalf("lapsed: %+v", m)
	}
	var biz struct {
		Access      string   `json:"access"`
		Permissions []string `json:"permissions"`
	}
	for _, c := range []*testkit.Client{owner, staff} {
		c.Must(200, "GET", c.B(""), nil, &biz)
		if biz.Access != "read_only" {
			t.Fatalf("access %q", biz.Access)
		}
		for _, p := range biz.Permissions {
			if !strings.HasSuffix(p, ".view") {
				t.Fatalf("read-only business offers %s", p)
			}
		}
		c.Must(200, "GET", c.B("/customers"), nil, nil)
		var e struct {
			Error struct{ Code string } `json:"error"`
		}
		if got := c.Do("POST", c.B("/customers"), customer, &e); got != 402 || e.Error.Code != "membership_required" {
			t.Fatalf("write on read-only business: %d %+v", got, e)
		}
		c.Must(204, "POST", c.B("/notifications/read"), nil, nil)
	}
	// No new business either, until the membership is renewed.
	owner.Must(402, "POST", "/api/v1/businesses", map[string]any{"legal_name": "Second Tea (Pty) Ltd"}, nil)

	// Renewing is still possible, and paying restores everything at once.
	var inv invoiceOut
	owner.Must(201, "POST", "/api/v1/me/billing/invoices", map[string]any{"kind": "monthly"}, &inv)
	admin.Must(201, "POST", "/api/v1/admin/billing/invoices/"+inv.ID+"/payments", map[string]any{"received_on": today(), "amount_cents": 9900}, &inv)
	if time.Until(*inv.PeriodStart) > time.Minute || time.Since(*inv.PeriodStart) > time.Minute {
		t.Fatalf("a lapsed member's month starts now, not at %s", inv.PeriodStart)
	}
	staff.Must(201, "POST", staff.B("/customers"), map[string]any{"name": "Clanwilliam Farmers"}, nil)
	staff.Must(200, "GET", staff.B(""), nil, &biz)
	if biz.Access != "full" {
		t.Fatalf("after renewal: %q", biz.Access)
	}
}

// Lifetime access ends billing: no further invoices, and it outlives any trial or month.
func TestLifetimeMembership(t *testing.T) {
	env := testkit.New(t)
	owner := env.Signup("Namaqua Flowers", false)
	admin := makeAdmin(t, env, "Lifetime Desk")
	var inv invoiceOut
	owner.Must(201, "POST", "/api/v1/me/billing/invoices", map[string]any{"kind": "lifetime"}, &inv)
	if inv.TotalCents != 199900 {
		t.Fatalf("lifetime price %d", inv.TotalCents)
	}
	// An invoice the member cancelled can still be paid: the money arrived.
	owner.Must(200, "POST", "/api/v1/me/billing/invoices/"+inv.ID+"/cancel", nil, nil)
	admin.Must(201, "POST", "/api/v1/admin/billing/invoices/"+inv.ID+"/payments", map[string]any{"received_on": today(), "amount_cents": 199900}, &inv)
	if inv.Status != "paid" || inv.PeriodEnd != nil {
		t.Fatalf("lifetime paid: %+v", inv)
	}
	sqlExec(t, env, `UPDATE memberships SET trial_ends_at = now() - interval '1 year'`)
	var m membershipOut
	owner.Must(200, "GET", "/api/v1/me/membership", nil, &m)
	if m.Status != billing.Lifetime || m.LifetimeSince == nil || m.AccessUntil != nil {
		t.Fatalf("lifetime: %+v", m)
	}
	owner.Must(409, "POST", "/api/v1/me/billing/invoices", map[string]any{"kind": "monthly"}, nil)
	owner.Must(201, "POST", owner.B("/customers"), map[string]any{"name": "Kamieskroon Hotel"}, nil)
}

// Seller details from the environment appear on the invoice, and a VAT-registered seller issues
// tax invoices with VAT included in the price.
func TestTaxInvoiceWithBankDetails(t *testing.T) {
	if got := billing.VATIncluded(9900); got != 1291 {
		t.Fatalf("VAT in R99: %d", got)
	}
	if got := billing.VATIncluded(199900); got != 26074 {
		t.Fatalf("VAT in R1999: %d", got)
	}
	env := testkit.NewWith(t, func(c *config.Config) {
		c.Billing.SellerVATNumber = "4123456789"
		c.Billing.BankName = "Test Bank"
		c.Billing.BankAccountHolder = "Mind your Business"
		c.Billing.BankAccountNumber = "62000000000"
		c.Billing.BankBranchCode = "250655"
		c.Billing.Email = "billing@example.co.za"
	})
	owner := env.Signup("Tankwa Salt", false)
	owner.Must(200, "PUT", "/api/v1/me/membership/bill-to", map[string]any{"name": "Tankwa Salt (Pty) Ltd", "vat_number": "4987654321"}, nil)
	owner.Must(422, "PUT", "/api/v1/me/membership/bill-to", map[string]any{"vat_number": "12345"}, nil)
	var m membershipOut
	owner.Must(200, "GET", "/api/v1/me/membership", nil, &m)
	if m.PayTo == nil || m.PayTo.AccountNumber != "62000000000" {
		t.Fatalf("pay to: %+v", m.PayTo)
	}
	var inv invoiceOut
	owner.Must(201, "POST", "/api/v1/me/billing/invoices", map[string]any{"kind": "monthly"}, &inv)
	if !inv.TaxInvoice || inv.VATCents != 1291 || inv.Seller.AccountNumber != "62000000000" || inv.BillToName != "Tankwa Salt (Pty) Ltd" {
		t.Fatalf("tax invoice: %+v", inv)
	}
	sent := 0
	for _, msg := range env.Mailer.Sent {
		if strings.Contains(msg.Text, inv.Reference) && strings.Contains(msg.Text, "62000000000") {
			sent++
		}
		if msg.To == "billing@example.co.za" && strings.Contains(msg.Subject, inv.Number) {
			sent++
		}
	}
	if sent != 2 {
		t.Fatalf("expected the member's invoice email and the billing desk's notice, got %d", sent)
	}
}

// Reminders go once per period to owners whose access is about to end or has just ended.
func TestMembershipReminders(t *testing.T) {
	env := testkit.New(t)
	env.Signup("Swartland Wines", false)
	employeeOnly := env.Client()
	employeeOnly.Must(201, "POST", "/api/v1/auth/register", map[string]any{"email": "no.business@example.co.za", "password": "correct horse battery staple", "full_name": "No Business", "accept_terms": true, "acknowledge_privacy": true, "acknowledge_future_services": true}, nil)
	sqlExec(t, env, `UPDATE memberships SET trial_ends_at = now() + interval '2 days'`)
	svc := billing.NewService(env.DB, env.Config, env.Mailer)

	count := func(subject string) (n int) {
		for _, m := range env.Mailer.Sent {
			if strings.Contains(m.Subject, subject) {
				n++
				if m.To != "swartland.wines@example.co.za" {
					t.Fatalf("reminder to %s, who owns no business", m.To)
				}
			}
		}
		return n
	}
	svc.Remind(context.Background())
	svc.Remind(context.Background())
	if n := count("trial ends on"); n != 1 {
		t.Fatalf("trial reminders: %d", n)
	}
	sqlExec(t, env, `UPDATE memberships SET trial_ends_at = now() - interval '1 hour'`)
	svc.Remind(context.Background())
	svc.Remind(context.Background())
	if n := count("trial has ended"); n != 1 {
		t.Fatalf("lapse notices: %d", n)
	}
}
