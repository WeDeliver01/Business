// Package invoicing owns customer invoices. Drafts are free to edit; issuing assigns the next
// sequential tax-invoice number and posts the journal in the same transaction. An issued
// invoice is never edited: it is voided by a reversing journal, and only while unpaid.
package invoicing

import (
	"context"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/doclines"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/crypto"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/numbering"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct {
	db     *database.DB
	ledger *ledger.Service
}

func NewHandler(db *database.DB, l *ledger.Service) *Handler { return &Handler{db: db, ledger: l} }

func (h *Handler) Routes(r chi.Router) {
	view, manage := authz.Require(authz.SalesView), authz.Require(authz.SalesManage)
	r.With(view).Get("/invoices", h.list)
	r.With(manage).Post("/invoices", h.create)
	r.With(view).Get("/invoices/{id}", h.get)
	r.With(manage).Put("/invoices/{id}", h.update)
	r.With(manage).Delete("/invoices/{id}", h.deleteDraft)
	r.With(manage).Post("/invoices/{id}/issue", h.issue)
	r.With(manage).Post("/invoices/{id}/void", h.void)
}

type Invoice struct {
	ID               uuid.UUID       `json:"id" db:"id"`
	Number           string          `json:"number" db:"number"`
	CustomerID       uuid.UUID       `json:"customer_id" db:"customer_id"`
	CustomerName     string          `json:"customer_name" db:"customer_name"`
	Status           string          `json:"status" db:"status"`
	IssueDate        web.Date        `json:"issue_date" db:"issue_date"`
	DueDate          web.Date        `json:"due_date" db:"due_date"`
	Reference        *string         `json:"reference" db:"reference"`
	Notes            *string         `json:"notes" db:"notes"`
	Currency         string          `json:"currency" db:"currency"`
	PricesIncludeTax bool            `json:"prices_include_tax" db:"prices_include_tax"`
	SubtotalCents    int64           `json:"subtotal_cents" db:"subtotal_cents"`
	TaxCents         int64           `json:"tax_cents" db:"tax_cents"`
	TotalCents       int64           `json:"total_cents" db:"total_cents"`
	AmountPaidCents  int64           `json:"amount_paid_cents" db:"amount_paid_cents"`
	BalanceCents     int64           `json:"balance_cents" db:"balance_cents"`
	DaysOverdue      int             `json:"days_overdue" db:"days_overdue"`
	JournalEntryID   *uuid.UUID      `json:"journal_entry_id" db:"journal_entry_id"`
	VoidEntryID      *uuid.UUID      `json:"void_journal_entry_id" db:"void_journal_entry_id"`
	IssuedAt         *time.Time      `json:"issued_at" db:"issued_at"`
	CreatedAt        time.Time       `json:"created_at" db:"created_at"`
	Lines            []doclines.Line `json:"lines,omitempty" db:"-"`
	Payments         []PaymentRef    `json:"payments,omitempty" db:"-"`
}

type PaymentRef struct {
	PaymentID   uuid.UUID `json:"payment_id" db:"payment_id"`
	PaymentDate web.Date  `json:"payment_date" db:"payment_date"`
	AmountCents int64     `json:"amount_cents" db:"amount_cents"`
	Reference   *string   `json:"reference" db:"reference"`
	Status      string    `json:"status" db:"status"`
}

const invoiceSelect = `
	SELECT i.id, i.number, i.customer_id, c.name AS customer_name, i.status, i.issue_date, i.due_date, i.reference, i.notes, i.currency,
	       i.prices_include_tax, i.subtotal_cents, i.tax_cents, i.total_cents, i.amount_paid_cents,
	       CASE WHEN i.status IN ('issued','partially_paid') THEN i.total_cents - i.amount_paid_cents ELSE 0 END AS balance_cents,
	       CASE WHEN i.status IN ('issued','partially_paid') AND i.due_date < $1 THEN ($1::date - i.due_date) ELSE 0 END AS days_overdue,
	       i.journal_entry_id, i.void_journal_entry_id, i.issued_at, i.created_at
	FROM invoices i JOIN customers c ON c.id = i.customer_id`

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	// status: a stored status, or open/outstanding (issued or part paid), or overdue (open and past due).
	status := web.QString(r, "status")
	customer, err := web.QUUID(r, "customer_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	product, err := web.QUUID(r, "product_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	asOf, err := web.QDate(r, "as_of", web.Today())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	from, err := web.QDate(r, "from", time.Time{})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	to, err := web.QDate(r, "to", time.Time{})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	overdue := web.QString(r, "overdue") == "true" || status == "overdue"
	if status == "overdue" || status == "outstanding" {
		status = "open"
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Invoice], error) {
		rows, err := database.Collect[Invoice](tx.Query(ctx, invoiceSelect+`
			WHERE ($2 = '' OR i.status = $2 OR ($2 = 'open' AND i.status IN ('issued','partially_paid')))
			  AND ($3::uuid IS NULL OR i.customer_id = $3)
			  AND (NOT $4 OR (i.status IN ('issued','partially_paid') AND i.due_date < $1))
			  AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM invoice_lines l WHERE l.invoice_id = i.id AND l.product_id = $5))
			  AND ($6::date = '0001-01-01' OR i.issue_date >= $6)
			  AND ($7::date = '0001-01-01' OR i.issue_date <= $7)
			ORDER BY i.issue_date DESC, i.number DESC LIMIT 500`, asOf, status, customer, overdue, product, from, to))
		return httpx.List[Invoice]{Data: rows}, err
	})
}

func (h *Handler) load(ctx context.Context, tx pgx.Tx, id uuid.UUID, lock bool) (*Invoice, error) {
	q := invoiceSelect + ` WHERE i.id = $2`
	if lock {
		q += ` FOR UPDATE OF i`
	}
	inv, err := database.One[Invoice](tx.Query(ctx, q, web.Today(), id))
	if database.NotFound(err) {
		return nil, httpx.NotFound("invoice")
	}
	if err != nil {
		return nil, err
	}
	inv.Lines, err = database.Collect[doclines.Line](tx.Query(ctx, `
		SELECT l.id, l.line_no, l.product_id, NULL::uuid AS purchase_order_line_id, l.description, l.quantity, l.unit_price_cents, l.discount_bp,
		       l.account_id, a.name AS account_name, l.tax_rate_id, t.rate_bp AS tax_rate_bp, l.subtotal_cents, l.tax_cents, l.total_cents,
		       l.cost_centre_id, l.project_id, l.job_id
		FROM invoice_lines l JOIN accounts a ON a.id = l.account_id JOIN tax_rates t ON t.id = l.tax_rate_id
		WHERE l.invoice_id = $1 ORDER BY l.line_no`, id))
	if err != nil {
		return nil, err
	}
	inv.Payments, err = database.Collect[PaymentRef](tx.Query(ctx, `
		SELECT p.id AS payment_id, p.payment_date, a.amount_cents, p.reference, p.status
		FROM payment_allocations a JOIN payments p ON p.id = a.payment_id WHERE a.invoice_id = $1 ORDER BY p.payment_date`, id))
	return &inv, err
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Invoice, error) {
		return h.load(ctx, tx, id, false)
	})
}

type Input struct {
	CustomerID       uuid.UUID        `json:"customer_id"`
	IssueDate        web.Date         `json:"issue_date"`
	DueDate          web.Date         `json:"due_date"`
	Reference        *string          `json:"reference"`
	Notes            *string          `json:"notes"`
	PricesIncludeTax bool             `json:"prices_include_tax"`
	Lines            []doclines.Input `json:"lines"`
	Issue            bool             `json:"issue"`
}

func (in Input) Validate() map[string]string {
	v := validate.V{}
	if in.CustomerID == uuid.Nil {
		v.Add("customer_id", "is required")
	}
	if in.IssueDate.IsZero() {
		v.Add("issue_date", "is required")
	}
	if !in.DueDate.IsZero() && in.DueDate.Before(in.IssueDate.Time) {
		v.Add("due_date", "cannot be before the issue date")
	}
	if in.Reference != nil {
		v.MaxLen("reference", *in.Reference, 100)
	}
	return v.Result()
}

// save writes header and lines of a draft (insert when id is nil).
func (h *Handler) save(ctx context.Context, tx pgx.Tx, p *authz.Principal, id *uuid.UUID, in Input) (uuid.UUID, error) {
	var terms int
	err := tx.QueryRow(ctx, `SELECT payment_terms_days FROM customers WHERE id = $1 AND is_active`, in.CustomerID).Scan(&terms)
	if database.NotFound(err) {
		return uuid.Nil, httpx.Invalid(map[string]string{"customer_id": "customer not found or archived"})
	}
	if err != nil {
		return uuid.Nil, err
	}
	due := in.DueDate
	if due.IsZero() {
		due = web.D(in.IssueDate.AddDate(0, 0, terms))
	}
	lines, totals, err := doclines.Price(ctx, tx, h.ledger, doclines.Sales, in.PricesIncludeTax, in.Lines)
	if err != nil {
		return uuid.Nil, err
	}
	var invID uuid.UUID
	if id == nil {
		err = tx.QueryRow(ctx, `INSERT INTO invoices (business_id, number, customer_id, status, issue_date, due_date, reference, notes,
			prices_include_tax, subtotal_cents, tax_cents, total_cents, created_by)
			VALUES ($1,$2,$3,'draft',$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
			p.BusinessID, "DRAFT-"+strings.ToUpper(crypto.Token(5)), in.CustomerID, in.IssueDate, due, in.Reference, in.Notes,
			in.PricesIncludeTax, totals.Subtotal, totals.Tax, totals.Total, p.UserID).Scan(&invID)
	} else {
		invID = *id
		_, err = tx.Exec(ctx, `UPDATE invoices SET customer_id = $2, issue_date = $3, due_date = $4, reference = $5, notes = $6,
			prices_include_tax = $7, subtotal_cents = $8, tax_cents = $9, total_cents = $10 WHERE id = $1`,
			invID, in.CustomerID, in.IssueDate, due, in.Reference, in.Notes, in.PricesIncludeTax, totals.Subtotal, totals.Tax, totals.Total)
		if err == nil {
			_, err = tx.Exec(ctx, `DELETE FROM invoice_lines WHERE invoice_id = $1`, invID)
		}
	}
	if err != nil {
		return uuid.Nil, err
	}
	for _, l := range lines {
		if _, err := tx.Exec(ctx, `INSERT INTO invoice_lines (business_id, invoice_id, line_no, product_id, description, quantity, unit_price_cents,
			discount_bp, account_id, tax_rate_id, subtotal_cents, tax_cents, total_cents, cost_centre_id, project_id, job_id)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
			p.BusinessID, invID, l.LineNo, l.ProductID, l.Description, l.Quantity, l.UnitPriceCents, l.DiscountBP, l.AccountID, l.TaxRateID,
			l.SubtotalCents, l.TaxCents, l.TotalCents, l.CostCentreID, l.ProjectID, l.JobID); err != nil {
			return uuid.Nil, err
		}
	}
	return invID, nil
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in Input) (*Invoice, error) {
		id, err := h.save(ctx, tx, p, nil, in)
		if err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "invoice.create", "invoice", id.String(), nil, in); err != nil {
			return nil, err
		}
		if in.Issue {
			return h.doIssue(ctx, tx, p, id)
		}
		return h.load(ctx, tx, id, false)
	})
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in Input) (*Invoice, error) {
		cur, err := h.load(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if cur.Status != "draft" {
			return nil, httpx.Conflict("not_draft", "only draft invoices can be edited; void and reissue instead")
		}
		if _, err := h.save(ctx, tx, p, &id, in); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "invoice.update", "invoice", id.String(), cur, in); err != nil {
			return nil, err
		}
		if in.Issue {
			return h.doIssue(ctx, tx, p, id)
		}
		return h.load(ctx, tx, id, false)
	})
}

func (h *Handler) deleteDraft(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, http.StatusNoContent, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		cur, err := h.load(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if cur.Status != "draft" {
			return nil, httpx.Conflict("not_draft", "only drafts can be deleted; void issued invoices")
		}
		if _, err := tx.Exec(ctx, `DELETE FROM invoices WHERE id = $1`, id); err != nil {
			return nil, err
		}
		return nil, audit.Record(ctx, tx, "invoice.delete_draft", "invoice", id.String(), cur, nil)
	})
}

func (h *Handler) issue(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Invoice, error) {
		return h.doIssue(ctx, tx, p, id)
	})
}

func (h *Handler) doIssue(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID) (*Invoice, error) {
	inv, err := h.load(ctx, tx, id, true)
	if err != nil {
		return nil, err
	}
	if inv.Status != "draft" {
		return nil, httpx.Conflict("already_issued", "invoice %s is already %s", inv.Number, inv.Status)
	}
	number, _, err := numbering.Next(ctx, tx, p.BusinessID, "INV")
	if err != nil {
		return nil, err
	}
	totals := doclines.Totals{Subtotal: inv.SubtotalCents, Tax: inv.TaxCents, Total: inv.TotalCents}
	jl, err := doclines.Journal(ctx, tx, h.ledger, doclines.Sales, inv.Lines, totals, inv.CustomerID, number+" "+inv.CustomerName)
	if err != nil {
		return nil, err
	}
	e, err := h.ledger.Post(ctx, tx, ledger.EntryInput{Date: inv.IssueDate.Time, Reference: number,
		Description: "Invoice " + number + " to " + inv.CustomerName, SourceType: "invoice", SourceID: &id, Lines: jl})
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `UPDATE invoices SET status = 'issued', number = $2, journal_entry_id = $3, issued_at = now() WHERE id = $1`, id, number, e.ID); err != nil {
		return nil, err
	}
	if err := audit.Record(ctx, tx, "invoice.issue", "invoice", id.String(), nil, map[string]any{"number": number, "total_cents": inv.TotalCents}); err != nil {
		return nil, err
	}
	return h.load(ctx, tx, id, false)
}

type VoidInput struct {
	Reason string   `json:"reason"`
	Date   web.Date `json:"date"`
}

func (in VoidInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("reason", in.Reason)
	return v.Result()
}

func (h *Handler) void(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in VoidInput) (*Invoice, error) {
		inv, err := h.load(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if inv.Status == "draft" || inv.Status == "void" {
			return nil, httpx.Conflict("not_issued", "only issued invoices can be voided")
		}
		if inv.AmountPaidCents > 0 {
			return nil, httpx.Conflict("has_payments", "reverse the payments on %s before voiding it", inv.Number)
		}
		date := in.Date.Time
		if date.IsZero() {
			date = web.Today()
			if date.Before(inv.IssueDate.Time) {
				date = inv.IssueDate.Time
			}
		}
		rev, err := h.ledger.Reverse(ctx, tx, *inv.JournalEntryID, date, "void invoice "+inv.Number+": "+in.Reason, "invoice_void")
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE invoices SET status = 'void', void_journal_entry_id = $2, voided_at = now() WHERE id = $1`, id, rev.ID); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "invoice.void", "invoice", id.String(), map[string]string{"status": inv.Status}, map[string]any{"reason": in.Reason, "reversal": rev.ID}); err != nil {
			return nil, err
		}
		return h.load(ctx, tx, id, false)
	})
}
