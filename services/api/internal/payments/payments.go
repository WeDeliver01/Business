// Package payments records money received from customers and paid to suppliers, allocated to
// invoices and bills. Document balances are always recomputed from posted allocations, never
// incremented, so a reversal can never leave a stale "amount paid".
package payments

import (
	"context"
	"fmt"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/expenses"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Service struct{ ledger *ledger.Service }

func NewService(l *ledger.Service) *Service { return &Service{ledger: l} }

type Handler struct {
	db  *database.DB
	svc *Service
}

func NewHandler(db *database.DB, s *Service) *Handler { return &Handler{db: db, svc: s} }

func (h *Handler) Routes(r chi.Router) {
	r.With(anyOf(authz.SalesView, authz.PurchasesView)).Get("/payments", h.list)
	r.With(authz.Require(authz.PaymentsManage)).Post("/payments", h.create)
	r.With(anyOf(authz.SalesView, authz.PurchasesView)).Get("/payments/{id}", h.get)
	r.With(authz.Require(authz.PaymentsManage)).Post("/payments/{id}/reverse", h.reverse)
}

func anyOf(perms ...authz.Permission) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			p := authz.From(r.Context())
			for _, perm := range perms {
				if p.Can(perm) {
					next.ServeHTTP(w, r)
					return
				}
			}
			httpx.Fail(w, r, httpx.Forbidden("your role does not allow this"))
		})
	}
}

type Allocation struct {
	InvoiceID   *uuid.UUID `json:"invoice_id,omitempty" db:"invoice_id"`
	BillID      *uuid.UUID `json:"bill_id,omitempty" db:"bill_id"`
	DocNumber   string     `json:"document_number" db:"document_number"`
	AmountCents int64      `json:"amount_cents" db:"amount_cents"`
}

type Payment struct {
	ID                uuid.UUID    `json:"id" db:"id"`
	Direction         string       `json:"direction" db:"direction"`
	PaymentDate       web.Date     `json:"payment_date" db:"payment_date"`
	BankAccountID     uuid.UUID    `json:"bank_account_id" db:"bank_account_id"`
	BankAccountName   string       `json:"bank_account_name" db:"bank_account_name"`
	CustomerID        *uuid.UUID   `json:"customer_id" db:"customer_id"`
	SupplierID        *uuid.UUID   `json:"supplier_id" db:"supplier_id"`
	ContactName       string       `json:"contact_name" db:"contact_name"`
	AmountCents       int64        `json:"amount_cents" db:"amount_cents"`
	Method            string       `json:"method" db:"method"`
	Reference         *string      `json:"reference" db:"reference"`
	BankTransactionID *uuid.UUID   `json:"bank_transaction_id" db:"bank_transaction_id"`
	JournalEntryID    uuid.UUID    `json:"journal_entry_id" db:"journal_entry_id"`
	Status            string       `json:"status" db:"status"`
	CreatedAt         time.Time    `json:"created_at" db:"created_at"`
	Allocations       []Allocation `json:"allocations" db:"-"`
}

const paymentSelect = `
	SELECT p.id, p.direction, p.payment_date, p.bank_account_id, ba.name AS bank_account_name, p.customer_id, p.supplier_id,
	       coalesce(c.name, s.name) AS contact_name, p.amount_cents, p.method, p.reference, p.bank_transaction_id,
	       p.journal_entry_id, p.status, p.created_at
	FROM payments p JOIN bank_accounts ba ON ba.id = p.bank_account_id
	LEFT JOIN customers c ON c.id = p.customer_id LEFT JOIN suppliers s ON s.id = p.supplier_id`

func (s *Service) Load(ctx context.Context, tx pgx.Tx, id uuid.UUID) (*Payment, error) {
	p, err := database.One[Payment](tx.Query(ctx, paymentSelect+` WHERE p.id = $1`, id))
	if database.NotFound(err) {
		return nil, httpx.NotFound("payment")
	}
	if err != nil {
		return nil, err
	}
	p.Allocations, err = database.Collect[Allocation](tx.Query(ctx, `
		SELECT a.invoice_id, a.bill_id, coalesce(i.number, b.number) AS document_number, a.amount_cents
		FROM payment_allocations a LEFT JOIN invoices i ON i.id = a.invoice_id LEFT JOIN bills b ON b.id = a.bill_id
		WHERE a.payment_id = $1`, id))
	return &p, err
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	dir := web.QString(r, "direction")
	customer, err := web.QUUID(r, "customer_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Payment], error) {
		if dir == "received" && !p.Can(authz.SalesView) || dir == "made" && !p.Can(authz.PurchasesView) {
			return httpx.List[Payment]{}, httpx.Forbidden("your role does not allow this")
		}
		rows, err := database.Collect[Payment](tx.Query(ctx, paymentSelect+`
			WHERE ($1 = '' OR p.direction = $1)
			  AND (p.direction <> 'received' OR $2) AND (p.direction <> 'made' OR $3)
			  AND ($4::uuid IS NULL OR p.customer_id = $4)
			ORDER BY p.payment_date DESC, p.created_at DESC LIMIT 500`, dir, p.Can(authz.SalesView), p.Can(authz.PurchasesView), customer))
		return httpx.List[Payment]{Data: rows}, err
	})
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Payment, error) {
		return h.svc.Load(ctx, tx, id)
	})
}

type Input struct {
	Direction         string       `json:"direction"`
	PaymentDate       web.Date     `json:"payment_date"`
	BankAccountID     uuid.UUID    `json:"bank_account_id"`
	CustomerID        *uuid.UUID   `json:"customer_id"`
	SupplierID        *uuid.UUID   `json:"supplier_id"`
	AmountCents       int64        `json:"amount_cents"`
	Method            string       `json:"method"`
	Reference         *string      `json:"reference"`
	Allocations       []Allocation `json:"allocations"`
	BankTransactionID *uuid.UUID   `json:"-"`
}

func (in *Input) Validate() map[string]string {
	v := validate.V{}
	v.OneOf("direction", in.Direction, "received", "made")
	if in.PaymentDate.IsZero() {
		v.Add("payment_date", "is required")
	}
	if in.BankAccountID == uuid.Nil {
		v.Add("bank_account_id", "is required")
	}
	v.Positive("amount_cents", in.AmountCents)
	if in.Method == "" {
		in.Method = "eft"
	}
	v.OneOf("method", in.Method, "eft", "card", "cash", "debit_order", "other")
	if in.Direction == "received" && in.CustomerID == nil {
		v.Add("customer_id", "is required for a payment received")
	}
	if in.Direction == "made" && in.SupplierID == nil {
		v.Add("supplier_id", "is required for a payment made")
	}
	if len(in.Allocations) == 0 {
		v.Add("allocations", "allocate the payment to at least one document")
	}
	var sum int64
	for _, a := range in.Allocations {
		sum += a.AmountCents
	}
	if len(in.Allocations) > 0 && sum != in.AmountCents {
		v.Add("allocations", fmt.Sprintf("allocations total %d but the payment is %d", sum, in.AmountCents))
	}
	return v.Result()
}

// Record posts a payment and applies its allocations. Reconciliation calls it to turn a bank
// line into a payment.
func (s *Service) Record(ctx context.Context, tx pgx.Tx, p *authz.Principal, in Input) (*Payment, error) {
	if f := (&in).Validate(); f != nil {
		return nil, httpx.Invalid(f)
	}
	bankLedger, _, err := expenses.BankLedgerAccount(ctx, tx, in.BankAccountID)
	if err != nil {
		return nil, err
	}
	var control uuid.UUID
	var contactName string
	if in.Direction == "received" {
		in.SupplierID = nil
		if err := tx.QueryRow(ctx, `SELECT name FROM customers WHERE id = $1`, in.CustomerID).Scan(&contactName); err != nil {
			return nil, httpx.Invalid(map[string]string{"customer_id": "customer not found"})
		}
		control, err = s.ledger.SystemAccount(ctx, tx, ledger.KeyAR)
	} else {
		in.CustomerID = nil
		if err := tx.QueryRow(ctx, `SELECT name FROM suppliers WHERE id = $1`, in.SupplierID).Scan(&contactName); err != nil {
			return nil, httpx.Invalid(map[string]string{"supplier_id": "supplier not found"})
		}
		control, err = s.ledger.SystemAccount(ctx, tx, ledger.KeyAP)
	}
	if err != nil {
		return nil, err
	}
	seen := map[uuid.UUID]bool{}
	for i, a := range in.Allocations {
		field := fmt.Sprintf("allocations[%d]", i)
		if a.AmountCents <= 0 {
			return nil, httpx.Invalid(map[string]string{field: "amount must be greater than zero"})
		}
		var docID uuid.UUID
		var status, number string
		var balance int64
		var contact uuid.UUID
		var docDate time.Time
		if in.Direction == "received" {
			if a.InvoiceID == nil || a.BillID != nil {
				return nil, httpx.Invalid(map[string]string{field: "payments received are allocated to invoices"})
			}
			docID = *a.InvoiceID
			err = tx.QueryRow(ctx, `SELECT number, status, total_cents - amount_paid_cents, customer_id, issue_date FROM invoices WHERE id = $1 FOR UPDATE`, docID).
				Scan(&number, &status, &balance, &contact, &docDate)
			if err == nil && contact != *in.CustomerID {
				return nil, httpx.Invalid(map[string]string{field: "invoice " + number + " belongs to another customer"})
			}
			if err == nil && status != "issued" && status != "partially_paid" {
				return nil, httpx.Invalid(map[string]string{field: "invoice " + number + " is " + status})
			}
		} else {
			if a.BillID == nil || a.InvoiceID != nil {
				return nil, httpx.Invalid(map[string]string{field: "payments made are allocated to bills"})
			}
			docID = *a.BillID
			err = tx.QueryRow(ctx, `SELECT number, status, total_cents - amount_paid_cents, supplier_id, bill_date FROM bills WHERE id = $1 FOR UPDATE`, docID).
				Scan(&number, &status, &balance, &contact, &docDate)
			if err == nil && contact != *in.SupplierID {
				return nil, httpx.Invalid(map[string]string{field: "bill " + number + " belongs to another supplier"})
			}
			if err == nil && status != "posted" && status != "partially_paid" {
				return nil, httpx.Invalid(map[string]string{field: "bill " + number + " is " + status})
			}
		}
		if database.NotFound(err) {
			return nil, httpx.Invalid(map[string]string{field: "document not found"})
		}
		if err != nil {
			return nil, err
		}
		if seen[docID] {
			return nil, httpx.Invalid(map[string]string{field: "document allocated twice"})
		}
		seen[docID] = true
		if a.AmountCents > balance {
			return nil, httpx.Invalid(map[string]string{field: fmt.Sprintf("%s has %d outstanding; allocate no more than that", number, balance)})
		}
		if in.PaymentDate.Before(docDate) {
			return nil, httpx.Invalid(map[string]string{"payment_date": "cannot be before the date of " + number})
		}
	}
	id := uuid.New()
	ref := ""
	if in.Reference != nil {
		ref = *in.Reference
	}
	desc := "Payment received from " + contactName
	lines := []ledger.LineInput{
		{AccountID: bankLedger, Debit: in.AmountCents, Description: desc},
		{AccountID: control, Credit: in.AmountCents, Description: desc, CustomerID: in.CustomerID},
	}
	if in.Direction == "made" {
		desc = "Payment to " + contactName
		lines = []ledger.LineInput{
			{AccountID: control, Debit: in.AmountCents, Description: desc, SupplierID: in.SupplierID},
			{AccountID: bankLedger, Credit: in.AmountCents, Description: desc},
		}
	}
	if ref != "" {
		desc += " (" + ref + ")"
	}
	e, err := s.ledger.Post(ctx, tx, ledger.EntryInput{Date: in.PaymentDate.Time, Description: desc, SourceType: "payment", SourceID: &id, Lines: lines})
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO payments (id, business_id, direction, payment_date, bank_account_id, customer_id, supplier_id, amount_cents,
		method, reference, bank_transaction_id, journal_entry_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,nullif($10,''),$11,$12,$13)`,
		id, p.BusinessID, in.Direction, in.PaymentDate, in.BankAccountID, in.CustomerID, in.SupplierID, in.AmountCents, in.Method, ref,
		in.BankTransactionID, e.ID, p.UserID); err != nil {
		return nil, err
	}
	for _, a := range in.Allocations {
		if _, err := tx.Exec(ctx, `INSERT INTO payment_allocations (business_id, payment_id, invoice_id, bill_id, amount_cents) VALUES ($1,$2,$3,$4,$5)`,
			p.BusinessID, id, a.InvoiceID, a.BillID, a.AmountCents); err != nil {
			return nil, err
		}
	}
	if err := Refresh(ctx, tx, id); err != nil {
		return nil, err
	}
	if err := audit.Record(ctx, tx, "payment.create", "payment", id.String(), nil, in); err != nil {
		return nil, err
	}
	return s.Load(ctx, tx, id)
}

// Refresh recomputes amount_paid and status of every document a payment touches.
func Refresh(ctx context.Context, tx pgx.Tx, paymentID uuid.UUID) error {
	if _, err := tx.Exec(ctx, `
		UPDATE invoices i SET amount_paid_cents = x.paid,
		       status = CASE WHEN x.paid = 0 THEN 'issued' WHEN x.paid >= i.total_cents THEN 'paid' ELSE 'partially_paid' END
		FROM (SELECT a.invoice_id, coalesce(sum(a.amount_cents) FILTER (WHERE p.status = 'posted'), 0) AS paid
		      FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
		      WHERE a.invoice_id IN (SELECT invoice_id FROM payment_allocations WHERE payment_id = $1 AND invoice_id IS NOT NULL)
		      GROUP BY a.invoice_id) x
		WHERE i.id = x.invoice_id AND i.status <> 'void'`, paymentID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `
		UPDATE bills b SET amount_paid_cents = x.paid,
		       status = CASE WHEN x.paid = 0 THEN 'posted' WHEN x.paid >= b.total_cents THEN 'paid' ELSE 'partially_paid' END
		FROM (SELECT a.bill_id, coalesce(sum(a.amount_cents) FILTER (WHERE p.status = 'posted'), 0) AS paid
		      FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
		      WHERE a.bill_id IN (SELECT bill_id FROM payment_allocations WHERE payment_id = $1 AND bill_id IS NOT NULL)
		      GROUP BY a.bill_id) x
		WHERE b.id = x.bill_id AND b.status <> 'void'`, paymentID)
	return err
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in Input) (*Payment, error) {
		return h.svc.Record(ctx, tx, p, in)
	})
}

type ReverseInput struct {
	Reason string   `json:"reason"`
	Date   web.Date `json:"date"`
}

func (in ReverseInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("reason", in.Reason)
	return v.Result()
}

func (h *Handler) reverse(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ReverseInput) (*Payment, error) {
		pay, err := h.svc.Load(ctx, tx, id)
		if err != nil {
			return nil, err
		}
		if pay.Status != "posted" {
			return nil, httpx.Conflict("already_reversed", "this payment is already reversed")
		}
		var reconciled bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM reconciliation_matches m JOIN journal_lines l ON l.id = m.journal_line_id
			WHERE l.journal_entry_id = $1 AND m.unmatched_at IS NULL)`, pay.JournalEntryID).Scan(&reconciled); err != nil {
			return nil, err
		}
		if reconciled {
			return nil, httpx.Conflict("reconciled", "this payment is reconciled to a bank line; unmatch it first")
		}
		rev, err := h.svc.ledger.Reverse(ctx, tx, pay.JournalEntryID, in.Date.Time, in.Reason, "reversal")
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE payments SET status = 'reversed', reversal_entry_id = $2 WHERE id = $1`, id, rev.ID); err != nil {
			return nil, err
		}
		if err := Refresh(ctx, tx, id); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "payment.reverse", "payment", id.String(), nil, map[string]any{"reason": in.Reason}); err != nil {
			return nil, err
		}
		return h.svc.Load(ctx, tx, id)
	})
}
