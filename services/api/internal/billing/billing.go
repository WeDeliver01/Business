// Package billing is membership: the 14-day trial, monthly and lifetime membership paid by EFT
// against an invoice, the payments recorded against those invoices, and the access rule that
// makes a business read-only when none of its owners is a member.
//
// A membership belongs to a person's account. It covers every business the person owns, and the
// people they invite work under it. There are no tiers: a member has everything.
package billing

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/mailer"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

// Prices include VAT when the seller is VAT registered. Each invoice keeps the price it was
// issued at, so changing these never changes an issued invoice.
const (
	TrialDays          = 14
	MonthlyPriceCents  = int64(9900)
	LifetimePriceCents = int64(199900)
	// An invoice asks for payment within this many days. Access is not tied to it: the
	// membership runs to the end of what has been paid for.
	InvoiceDueDays = 7
	// Members are reminded this long before their access ends.
	ReminderBefore = 3 * 24 * time.Hour
	vatRateBP      = 1500
)

// Statuses of a membership.
const (
	Trialing = "trialing"
	Active   = "active"
	Lifetime = "lifetime"
	Lapsed   = "lapsed"
)

type Service struct {
	db   *database.DB
	cfg  config.Config
	mail mailer.Mailer
}

func NewService(db *database.DB, cfg config.Config, mail mailer.Mailer) *Service {
	return &Service{db: db, cfg: cfg, mail: mail}
}

// ---- access ----------------------------------------------------------------------------------

// ErrMembershipRequired is answered to changes in a business whose owners are not members.
func ErrMembershipRequired() *httpx.Error {
	return httpx.E(http.StatusPaymentRequired, "membership_required",
		"this business is read-only because the owner's membership has ended; the owner can renew it under Membership and billing")
}

// BusinessHasAccess reports whether the business in the transaction's scope has full access.
func BusinessHasAccess(ctx context.Context, q database.Querier) (bool, error) {
	var ok bool
	err := q.QueryRow(ctx, `SELECT business_has_access()`).Scan(&ok)
	return ok, err
}

// UserIsMember reports whether the person's own trial, paid month or lifetime access covers now.
func UserIsMember(ctx context.Context, q database.Querier, uid uuid.UUID) (bool, error) {
	var ok bool
	err := q.QueryRow(ctx, `SELECT membership_active($1)`, uid).Scan(&ok)
	return ok, err
}

// StartTrial gives a new account its trial. Called in the registration transaction.
func StartTrial(ctx context.Context, q database.Querier, uid uuid.UUID) error {
	_, err := q.Exec(ctx, `INSERT INTO memberships (user_id, trial_ends_at) VALUES ($1, now() + make_interval(days => $2))
		ON CONFLICT (user_id) DO NOTHING`, uid, TrialDays)
	return err
}

// IsPlatformAdmin reports whether the person may record payments for every member.
func IsPlatformAdmin(ctx context.Context, q database.Querier, uid uuid.UUID) (bool, error) {
	var ok bool
	err := q.QueryRow(ctx, `SELECT platform_admin FROM users WHERE id = $1`, uid).Scan(&ok)
	if database.NotFound(err) {
		return false, nil
	}
	return ok, err
}

// ---- membership ------------------------------------------------------------------------------

type BillTo struct {
	Name      *string `json:"name" db:"bill_to_name"`
	VATNumber *string `json:"vat_number" db:"bill_to_vat_number"`
	Address   *string `json:"address" db:"bill_to_address"`
}

func (in *BillTo) Validate() map[string]string {
	v := validate.V{}
	for _, f := range []**string{&in.Name, &in.VATNumber, &in.Address} {
		if *f != nil {
			t := strings.TrimSpace(**f)
			if t == "" {
				*f = nil
			} else {
				*f = &t
			}
		}
	}
	if in.Name != nil {
		v.MaxLen("name", *in.Name, 200)
	}
	if in.VATNumber != nil {
		v.VATNumber("vat_number", *in.VATNumber)
	}
	if in.Address != nil {
		v.MaxLen("address", *in.Address, 500)
	}
	return v.Result()
}

// PayTo is where an EFT goes. Absent when the server's bank details are not set up.
type PayTo struct {
	BankName      string `json:"bank_name"`
	AccountHolder string `json:"account_holder"`
	AccountNumber string `json:"account_number"`
	BranchCode    string `json:"branch_code"`
	AccountType   string `json:"account_type"`
}

type Membership struct {
	Status        string     `json:"status"` // trialing | active | lifetime | lapsed
	TrialEndsAt   time.Time  `json:"trial_ends_at"`
	PaidThrough   *time.Time `json:"paid_through"`
	LifetimeSince *time.Time `json:"lifetime_since"`
	// When full access ends (or ended, when lapsed). Null for lifetime members.
	AccessUntil *time.Time `json:"access_until"`
	// Whole days of access left, rounded up. Null for lifetime and lapsed memberships.
	DaysLeft           *int     `json:"days_left"`
	TrialDays          int      `json:"trial_days"`
	MonthlyPriceCents  int64    `json:"monthly_price_cents"`
	LifetimePriceCents int64    `json:"lifetime_price_cents"`
	BillTo             BillTo   `json:"bill_to"`
	OpenInvoice        *Invoice `json:"open_invoice"`
	PayTo              *PayTo   `json:"pay_to"`
	// Where to send proof of payment, when the server has one.
	ProofOfPaymentEmail *string `json:"proof_of_payment_email"`
	// Businesses the person owns, whose access follows this membership.
	OwnedBusinesses int  `json:"owned_businesses"`
	PlatformAdmin   bool `json:"platform_admin"`
}

type membershipRow struct {
	TrialEndsAt   time.Time  `db:"trial_ends_at"`
	PaidThrough   *time.Time `db:"paid_through"`
	LifetimeSince *time.Time `db:"lifetime_since"`
	BillTo
}

// state derives the status, the end of access and the days left at now.
func (m *membershipRow) state(now time.Time) (status string, until *time.Time, days *int) {
	switch {
	case m.LifetimeSince != nil:
		return Lifetime, nil, nil
	case m.PaidThrough != nil && m.PaidThrough.After(now):
		status, until = Active, m.PaidThrough
	case m.TrialEndsAt.After(now):
		status, until = Trialing, &m.TrialEndsAt
	default:
		end := m.TrialEndsAt
		if m.PaidThrough != nil && m.PaidThrough.After(end) {
			end = *m.PaidThrough
		}
		return Lapsed, &end, nil
	}
	d := int((until.Sub(now) + 24*time.Hour - time.Nanosecond) / (24 * time.Hour))
	return status, until, &d
}

func loadRow(ctx context.Context, q database.Querier, uid uuid.UUID, lock bool) (*membershipRow, error) {
	sql := `SELECT trial_ends_at, paid_through, lifetime_since, bill_to_name, bill_to_vat_number, bill_to_address FROM memberships WHERE user_id = $1`
	if lock {
		sql += ` FOR UPDATE`
	}
	m, err := database.One[membershipRow](q.Query(ctx, sql, uid))
	if database.NotFound(err) {
		// Accounts made before memberships existed got a row in the migration; this only
		// guards against a row removed by hand.
		if err := StartTrial(ctx, q, uid); err != nil {
			return nil, err
		}
		return loadRow(ctx, q, uid, lock)
	}
	if err != nil {
		return nil, err
	}
	return &m, nil
}

func (s *Service) payTo() *PayTo {
	b := s.cfg.Billing
	if !b.BankReady() {
		return nil
	}
	return &PayTo{BankName: b.BankName, AccountHolder: b.BankAccountHolder, AccountNumber: b.BankAccountNumber, BranchCode: b.BankBranchCode, AccountType: b.BankAccountType}
}

// Status is the person's membership as the billing page shows it.
func (s *Service) Status(ctx context.Context, q database.Querier, uid uuid.UUID) (*Membership, error) {
	row, err := loadRow(ctx, q, uid, false)
	if err != nil {
		return nil, err
	}
	out := &Membership{TrialEndsAt: row.TrialEndsAt, PaidThrough: row.PaidThrough, LifetimeSince: row.LifetimeSince, BillTo: row.BillTo,
		TrialDays: TrialDays, MonthlyPriceCents: MonthlyPriceCents, LifetimePriceCents: LifetimePriceCents, PayTo: s.payTo()}
	out.Status, out.AccessUntil, out.DaysLeft = row.state(time.Now())
	if e := s.cfg.Billing.Email; e != "" {
		out.ProofOfPaymentEmail = &e
	}
	open, err := database.Collect[Invoice](q.Query(ctx, invoiceSelect+` WHERE i.user_id = $1 AND i.status = 'awaiting_payment'`, uid))
	if err != nil {
		return nil, err
	}
	if len(open) > 0 {
		fill(&open[0])
		out.OpenInvoice = &open[0]
	}
	if err := q.QueryRow(ctx, `SELECT count(*) FROM business_members WHERE user_id = $1 AND role = 'owner' AND status = 'active'`, uid).Scan(&out.OwnedBusinesses); err != nil {
		return nil, err
	}
	out.PlatformAdmin, err = IsPlatformAdmin(ctx, q, uid)
	return out, err
}

// UpdateBillTo sets who future invoices are made out to.
func (s *Service) UpdateBillTo(ctx context.Context, q database.Querier, uid uuid.UUID, in BillTo) (*Membership, error) {
	if _, err := loadRow(ctx, q, uid, true); err != nil {
		return nil, err
	}
	if _, err := q.Exec(ctx, `UPDATE memberships SET bill_to_name = $2, bill_to_vat_number = $3, bill_to_address = $4 WHERE user_id = $1`,
		uid, in.Name, in.VATNumber, in.Address); err != nil {
		return nil, err
	}
	return s.Status(ctx, q, uid)
}

// ---- invoices --------------------------------------------------------------------------------

// Seller is who issued an invoice and where it is paid, as they were at issue.
type Seller struct {
	Name               string `json:"name"`
	Address            string `json:"address"`
	RegistrationNumber string `json:"registration_number"`
	VATNumber          string `json:"vat_number"`
	Email              string `json:"email"`
	BankName           string `json:"bank_name"`
	AccountHolder      string `json:"account_holder"`
	AccountNumber      string `json:"account_number"`
	BranchCode         string `json:"branch_code"`
	AccountType        string `json:"account_type"`
}

type Invoice struct {
	ID              uuid.UUID  `json:"id" db:"id"`
	Number          string     `json:"number" db:"number"`
	Reference       string     `json:"reference" db:"-"`
	Kind            string     `json:"kind" db:"kind"` // monthly | lifetime
	Description     string     `json:"description" db:"description"`
	TotalCents      int64      `json:"total_cents" db:"total_cents"`
	VATCents        int64      `json:"vat_cents" db:"vat_cents"`
	Status          string     `json:"status" db:"status"` // awaiting_payment | paid | cancelled
	TaxInvoice      bool       `json:"tax_invoice" db:"-"`
	BillToName      string     `json:"bill_to_name" db:"bill_to_name"`
	BillToEmail     string     `json:"bill_to_email" db:"bill_to_email"`
	BillToVATNumber *string    `json:"bill_to_vat_number" db:"bill_to_vat_number"`
	BillToAddress   *string    `json:"bill_to_address" db:"bill_to_address"`
	Seller          Seller     `json:"seller" db:"seller"`
	IssuedAt        time.Time  `json:"issued_at" db:"issued_at"`
	DueAt           time.Time  `json:"due_at" db:"due_at"`
	PaidAt          *time.Time `json:"paid_at" db:"paid_at"`
	CancelledAt     *time.Time `json:"cancelled_at" db:"cancelled_at"`
	PeriodStart     *time.Time `json:"period_start" db:"period_start"`
	PeriodEnd       *time.Time `json:"period_end" db:"period_end"`
	Payment         *Payment   `json:"payment" db:"-"`
}

const invoiceSelect = `
	SELECT i.id, i.number, i.kind, i.description, i.total_cents, i.vat_cents, i.status, i.bill_to_name, i.bill_to_email,
	       i.bill_to_vat_number, i.bill_to_address, i.seller, i.issued_at, i.due_at, i.paid_at, i.cancelled_at, i.period_start, i.period_end
	FROM membership_invoices i`

func fill(inv *Invoice) {
	inv.Reference = inv.Number
	inv.TaxInvoice = inv.Seller.VATNumber != ""
}

type Payment struct {
	ID            uuid.UUID `json:"id" db:"id"`
	InvoiceID     uuid.UUID `json:"invoice_id" db:"invoice_id"`
	InvoiceNumber string    `json:"invoice_number" db:"invoice_number"`
	Description   string    `json:"description" db:"description"`
	AmountCents   int64     `json:"amount_cents" db:"amount_cents"`
	Method        string    `json:"method" db:"method"`
	ReceivedOn    web.Date  `json:"received_on" db:"received_on"`
	BankReference *string   `json:"bank_reference" db:"bank_reference"`
	CreatedAt     time.Time `json:"created_at" db:"created_at"`
}

const paymentSelect = `
	SELECT p.id, p.invoice_id, i.number AS invoice_number, i.description, p.amount_cents, p.method, p.received_on, p.bank_reference, p.created_at
	FROM membership_payments p JOIN membership_invoices i ON i.id = p.invoice_id`

// Invoices lists the person's invoices, newest first.
func Invoices(ctx context.Context, q database.Querier, uid uuid.UUID) ([]Invoice, error) {
	rows, err := database.Collect[Invoice](q.Query(ctx, invoiceSelect+` WHERE i.user_id = $1 ORDER BY i.issued_at DESC, i.number DESC`, uid))
	for i := range rows {
		fill(&rows[i])
	}
	return rows, err
}

// Payments lists the person's payments, newest first.
func Payments(ctx context.Context, q database.Querier, uid uuid.UUID) ([]Payment, error) {
	return database.Collect[Payment](q.Query(ctx, paymentSelect+` WHERE p.user_id = $1 ORDER BY p.received_on DESC, p.created_at DESC`, uid))
}

// GetInvoice reads one invoice with its payment. With owner set, an invoice of anyone else's
// answers 404 like one that does not exist.
func GetInvoice(ctx context.Context, q database.Querier, id uuid.UUID, owner *uuid.UUID) (*Invoice, error) {
	sql := invoiceSelect + ` WHERE i.id = $1`
	args := []any{id}
	if owner != nil {
		sql += ` AND i.user_id = $2`
		args = append(args, *owner)
	}
	inv, err := database.One[Invoice](q.Query(ctx, sql, args...))
	if database.NotFound(err) {
		return nil, httpx.NotFound("invoice")
	}
	if err != nil {
		return nil, err
	}
	fill(&inv)
	pays, err := database.Collect[Payment](q.Query(ctx, paymentSelect+` WHERE p.invoice_id = $1`, id))
	if err != nil {
		return nil, err
	}
	if len(pays) > 0 {
		inv.Payment = &pays[0]
	}
	return &inv, nil
}

type IssueInput struct {
	Kind string `json:"kind"` // monthly | lifetime
}

func (in *IssueInput) Validate() map[string]string {
	v := validate.V{}
	v.OneOf("kind", in.Kind, "monthly", "lifetime")
	return v.Result()
}

// VATIncluded is the VAT inside a VAT-inclusive total at the standard rate, rounded to the cent.
func VATIncluded(total int64) int64 {
	return (total*vatRateBP + (10000+vatRateBP)/2) / (10000 + vatRateBP)
}

func (s *Service) seller() Seller {
	b := s.cfg.Billing
	return Seller{Name: b.SellerName, Address: b.SellerAddress, RegistrationNumber: b.SellerRegNumber, VATNumber: b.SellerVATNumber, Email: b.Email,
		BankName: b.BankName, AccountHolder: b.BankAccountHolder, AccountNumber: b.BankAccountNumber, BranchCode: b.BankBranchCode, AccountType: b.BankAccountType}
}

// Issue is the "pay for membership" button: it issues an invoice to pay by EFT. Pressing it again
// for the same kind returns the invoice already waiting; choosing the other kind cancels that one
// and issues a new one, so there is only ever one invoice to pay.
func (s *Service) Issue(ctx context.Context, uid uuid.UUID, in IssueInput) (*Invoice, error) {
	var out *Invoice
	issued, replaced := false, ""
	err := s.db.Tx(ctx, database.Scope{UserID: uid}, func(tx pgx.Tx) error {
		row, err := loadRow(ctx, tx, uid, true)
		if err != nil {
			return err
		}
		if row.LifetimeSince != nil {
			return httpx.Conflict("lifetime_member", "you have lifetime access; there is nothing more to pay")
		}
		var openID uuid.UUID
		var openKind, openNumber string
		err = tx.QueryRow(ctx, `SELECT id, kind, number FROM membership_invoices WHERE user_id = $1 AND status = 'awaiting_payment'`, uid).Scan(&openID, &openKind, &openNumber)
		switch {
		case err == nil && openKind == in.Kind:
			out, err = GetInvoice(ctx, tx, openID, &uid)
			return err
		case err == nil:
			if _, err := tx.Exec(ctx, `UPDATE membership_invoices SET status = 'cancelled', cancelled_at = now() WHERE id = $1`, openID); err != nil {
				return err
			}
			replaced = openNumber
		case !database.NotFound(err):
			return err
		}
		var name, email string
		if err := tx.QueryRow(ctx, `SELECT full_name, email FROM users WHERE id = $1`, uid).Scan(&name, &email); err != nil {
			return err
		}
		if row.Name != nil {
			name = *row.Name
		}
		total, desc := MonthlyPriceCents, "Mind your Business membership: one month"
		if in.Kind == "lifetime" {
			total, desc = LifetimePriceCents, "Mind your Business membership: lifetime access"
		}
		seller := s.seller()
		vat := int64(0)
		if seller.VATNumber != "" {
			vat = VATIncluded(total)
		}
		var seq int64
		if err := tx.QueryRow(ctx, `SELECT nextval('membership_invoice_number_seq')`).Scan(&seq); err != nil {
			return err
		}
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `
			INSERT INTO membership_invoices (user_id, number, kind, description, total_cents, vat_cents, bill_to_name, bill_to_email,
			                                 bill_to_vat_number, bill_to_address, seller, due_at)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11, now() + make_interval(days => $12)) RETURNING id`,
			uid, InvoiceNumber(seq), in.Kind, desc, total, vat, name, email, row.VATNumber, row.Address, seller, InvoiceDueDays).Scan(&id); err != nil {
			return err
		}
		issued = true
		out, err = GetInvoice(ctx, tx, id, &uid)
		return err
	})
	if err != nil {
		return nil, err
	}
	if issued {
		s.sendIssued(ctx, out, replaced)
	}
	return out, nil
}

// InvoiceNumber is also the EFT reference: short, no spaces or punctuation to mistype.
func InvoiceNumber(seq int64) string { return fmt.Sprintf("MYB%06d", seq) }

// Cancel withdraws an unpaid invoice. A member cancels their own; an administrator any.
func (s *Service) Cancel(ctx context.Context, q database.Querier, id uuid.UUID, owner *uuid.UUID) (*Invoice, error) {
	inv, err := GetInvoice(ctx, q, id, owner)
	if err != nil {
		return nil, err
	}
	if inv.Status != "awaiting_payment" {
		return nil, httpx.Conflict("not_open", "only an invoice awaiting payment can be cancelled; this one is %s", inv.Status)
	}
	if _, err := q.Exec(ctx, `UPDATE membership_invoices SET status = 'cancelled', cancelled_at = now() WHERE id = $1 AND status = 'awaiting_payment'`, id); err != nil {
		return nil, err
	}
	return GetInvoice(ctx, q, id, owner)
}

// ---- recording payments (platform administrators) --------------------------------------------

type RecordPaymentInput struct {
	ReceivedOn    web.Date `json:"received_on"`
	AmountCents   int64    `json:"amount_cents"`
	BankReference *string  `json:"bank_reference"`
}

func (in *RecordPaymentInput) Validate() map[string]string {
	v := validate.V{}
	if in.ReceivedOn.IsZero() {
		v.Add("received_on", "is required")
	} else if in.ReceivedOn.After(time.Now().Add(24 * time.Hour)) {
		v.Add("received_on", "cannot be in the future")
	}
	v.Positive("amount_cents", in.AmountCents)
	if in.BankReference != nil {
		t := strings.TrimSpace(*in.BankReference)
		in.BankReference = &t
		if t == "" {
			in.BankReference = nil
		} else {
			v.MaxLen("bank_reference", t, 100)
		}
	}
	return v.Result()
}

// RecordPayment records an EFT received against an invoice and extends the membership: a month
// from the later of now and the end of what is already covered (trial included), or lifetime.
// A cancelled invoice can still be paid, since the money arrived.
func (s *Service) RecordPayment(ctx context.Context, adminID, invoiceID uuid.UUID, in RecordPaymentInput) (*Invoice, error) {
	var out *Invoice
	err := s.db.Tx(ctx, database.Scope{UserID: adminID}, func(tx pgx.Tx) error {
		if ok, err := IsPlatformAdmin(ctx, tx, adminID); err != nil || !ok {
			if err != nil {
				return err
			}
			return httpx.Forbidden("only a platform administrator can record membership payments")
		}
		var uid uuid.UUID
		var kind, status string
		var total int64
		err := tx.QueryRow(ctx, `SELECT user_id, kind, status, total_cents FROM membership_invoices WHERE id = $1 FOR UPDATE`, invoiceID).
			Scan(&uid, &kind, &status, &total)
		if database.NotFound(err) {
			return httpx.NotFound("invoice")
		}
		if err != nil {
			return err
		}
		if status == "paid" {
			return httpx.Conflict("already_paid", "a payment is already recorded against this invoice")
		}
		if in.AmountCents != total {
			return httpx.Unprocessable("amount_mismatch", "this invoice is for %s; record the full amount, or settle a different amount outside the system", money.Format(total))
		}
		row, err := loadRow(ctx, tx, uid, true)
		if err != nil {
			return err
		}
		if row.LifetimeSince != nil {
			return httpx.Conflict("lifetime_member", "this member already has lifetime access; refund the payment instead")
		}
		if status == "cancelled" {
			// Paying it makes it the open invoice again; any other unpaid one goes.
			if _, err := tx.Exec(ctx, `UPDATE membership_invoices SET status = 'cancelled', cancelled_at = now()
				WHERE user_id = $1 AND status = 'awaiting_payment'`, uid); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `INSERT INTO membership_payments (invoice_id, user_id, amount_cents, received_on, bank_reference, recorded_by)
			VALUES ($1,$2,$3,$4,$5,$6)`, invoiceID, uid, in.AmountCents, in.ReceivedOn, in.BankReference, adminID); err != nil {
			return err
		}
		if kind == "lifetime" {
			if _, err := tx.Exec(ctx, `UPDATE memberships SET lifetime_since = now() WHERE user_id = $1`, uid); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE membership_invoices SET status = 'paid', paid_at = now(), cancelled_at = NULL WHERE id = $1`, invoiceID); err != nil {
				return err
			}
			// Nothing else is owed once access is for life.
			if _, err := tx.Exec(ctx, `UPDATE membership_invoices SET status = 'cancelled', cancelled_at = now()
				WHERE user_id = $1 AND status = 'awaiting_payment'`, uid); err != nil {
				return err
			}
		} else {
			if _, err := tx.Exec(ctx, `
				WITH p AS (SELECT greatest(now(), coalesce(paid_through, now()), trial_ends_at) AS start FROM memberships WHERE user_id = $2)
				UPDATE membership_invoices i SET status = 'paid', paid_at = now(), cancelled_at = NULL,
				       period_start = p.start, period_end = p.start + interval '1 month'
				FROM p WHERE i.id = $1`, invoiceID, uid); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE memberships m SET paid_through = i.period_end FROM membership_invoices i
				WHERE i.id = $1 AND m.user_id = i.user_id`, invoiceID); err != nil {
				return err
			}
		}
		out, err = GetInvoice(ctx, tx, invoiceID, nil)
		if err != nil {
			return err
		}
		return ConsoleLog(ctx, tx, adminID, "payment.record", invoiceID.String(), map[string]any{
			"number": out.Number, "member": out.BillToEmail, "amount_cents": in.AmountCents, "received_on": in.ReceivedOn, "bank_reference": in.BankReference})
	})
	if err != nil {
		return nil, err
	}
	s.sendReceipt(ctx, out)
	return out, nil
}

// AdminInvoice is an invoice with the member it belongs to, for the administrators' list.
type AdminInvoice struct {
	Invoice
	UserID       uuid.UUID `json:"user_id" db:"user_id"`
	MemberName   string    `json:"member_name" db:"member_name"`
	MemberEmail  string    `json:"member_email" db:"member_email"`
	MemberStatus string    `json:"member_status" db:"-"`
}

// AdminInvoices lists every member's invoices in a status, oldest unpaid first.
func AdminInvoices(ctx context.Context, q database.Querier, status string) ([]AdminInvoice, error) {
	rows, err := database.Collect[AdminInvoice](q.Query(ctx, `
		SELECT i.id, i.number, i.kind, i.description, i.total_cents, i.vat_cents, i.status, i.bill_to_name, i.bill_to_email,
		       i.bill_to_vat_number, i.bill_to_address, i.seller, i.issued_at, i.due_at, i.paid_at, i.cancelled_at, i.period_start, i.period_end,
		       i.user_id, u.full_name AS member_name, u.email AS member_email
		FROM membership_invoices i JOIN users u ON u.id = i.user_id
		WHERE ($1 = '' OR i.status = $1)
		ORDER BY CASE WHEN i.status = 'awaiting_payment' THEN i.issued_at END ASC NULLS LAST, i.issued_at DESC
		LIMIT 500`, status))
	if err != nil {
		return nil, err
	}
	now := time.Now()
	for i := range rows {
		fill(&rows[i].Invoice)
		m, err := loadRow(ctx, q, rows[i].UserID, false)
		if err != nil {
			return nil, err
		}
		rows[i].MemberStatus, _, _ = m.state(now)
	}
	return rows, nil
}

// ConsoleLog writes an action on billing to the platform console's log (platform_audit).
func ConsoleLog(ctx context.Context, q database.Querier, actor uuid.UUID, action, invoiceID string, detail map[string]any) error {
	d, err := json.Marshal(detail)
	if err != nil {
		return err
	}
	_, err = q.Exec(ctx, `INSERT INTO platform_audit (actor_user_id, actor_label, action, target_type, target_id, detail, ip)
		SELECT $1, email::text, $2, 'invoice', $3, $4, $5 FROM users WHERE id = $1`, actor, action, invoiceID, d, httpx.ClientIP(ctx))
	return err
}

// MembershipStatusSQL and AccessUntilSQL derive a membership's status and the end of its access
// in SQL, from a memberships row aliased ms, the same way Status does. A missing row is lapsed.
const (
	MembershipStatusSQL = `CASE WHEN ms.lifetime_since IS NOT NULL THEN 'lifetime' WHEN ms.paid_through > now() THEN 'active'
		WHEN ms.trial_ends_at > now() THEN 'trialing' ELSE 'lapsed' END`
	AccessUntilSQL = `CASE WHEN ms.lifetime_since IS NULL THEN greatest(ms.trial_ends_at, coalesce(ms.paid_through, ms.trial_ends_at)) END`
)
