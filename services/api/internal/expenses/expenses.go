// Package expenses owns supplier bills and direct income/expense transactions (money in or out
// of a bank account that never had an invoice or bill: a card purchase, a cash sale).
package expenses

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
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/numbering"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Service struct {
	ledger *ledger.Service
}

func NewService(l *ledger.Service) *Service { return &Service{ledger: l} }

type Handler struct {
	db  *database.DB
	svc *Service
}

func NewHandler(db *database.DB, s *Service) *Handler { return &Handler{db: db, svc: s} }

func (h *Handler) Routes(r chi.Router) {
	view, manage := authz.Require(authz.PurchasesView), authz.Require(authz.PurchasesManage)
	r.With(view).Get("/bills", h.list)
	r.With(manage).Post("/bills", h.create)
	r.With(view).Get("/bills/{id}", h.get)
	r.With(manage).Put("/bills/{id}", h.update)
	r.With(manage).Delete("/bills/{id}", h.deleteDraft)
	r.With(manage).Post("/bills/{id}/post", h.post)
	r.With(manage).Post("/bills/{id}/void", h.void)
	r.With(anyOf(authz.PurchasesView, authz.SalesView, authz.BankingView)).Get("/transactions", h.listTransactions)
	r.With(authz.Require(authz.TransactionsManage)).Post("/transactions", h.createTransaction)
	r.With(authz.Require(authz.TransactionsManage)).Post("/transactions/{id}/reverse", h.reverseTransaction)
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

type Bill struct {
	ID                uuid.UUID       `json:"id" db:"id"`
	Number            string          `json:"number" db:"number"`
	SupplierID        uuid.UUID       `json:"supplier_id" db:"supplier_id"`
	SupplierName      string          `json:"supplier_name" db:"supplier_name"`
	SupplierReference *string         `json:"supplier_reference" db:"supplier_reference"`
	PurchaseOrderID   *uuid.UUID      `json:"purchase_order_id" db:"purchase_order_id"`
	Status            string          `json:"status" db:"status"`
	BillDate          web.Date        `json:"bill_date" db:"bill_date"`
	DueDate           web.Date        `json:"due_date" db:"due_date"`
	Notes             *string         `json:"notes" db:"notes"`
	PricesIncludeTax  bool            `json:"prices_include_tax" db:"prices_include_tax"`
	SubtotalCents     int64           `json:"subtotal_cents" db:"subtotal_cents"`
	TaxCents          int64           `json:"tax_cents" db:"tax_cents"`
	TotalCents        int64           `json:"total_cents" db:"total_cents"`
	AmountPaidCents   int64           `json:"amount_paid_cents" db:"amount_paid_cents"`
	BalanceCents      int64           `json:"balance_cents" db:"balance_cents"`
	DaysOverdue       int             `json:"days_overdue" db:"days_overdue"`
	MatchStatus       *string         `json:"match_status" db:"match_status"`
	MatchNotes        *string         `json:"match_notes" db:"match_notes"`
	JournalEntryID    *uuid.UUID      `json:"journal_entry_id" db:"journal_entry_id"`
	DocumentCount     int             `json:"document_count" db:"document_count"`
	CreatedAt         time.Time       `json:"created_at" db:"created_at"`
	Lines             []doclines.Line `json:"lines,omitempty" db:"-"`
}

const billSelect = `
	SELECT b.id, b.number, b.supplier_id, s.name AS supplier_name, b.supplier_reference, b.purchase_order_id, b.status, b.bill_date, b.due_date,
	       b.notes, b.prices_include_tax, b.subtotal_cents, b.tax_cents, b.total_cents, b.amount_paid_cents,
	       CASE WHEN b.status IN ('posted','partially_paid') THEN b.total_cents - b.amount_paid_cents ELSE 0 END AS balance_cents,
	       CASE WHEN b.status IN ('posted','partially_paid') AND b.due_date < $1 THEN ($1::date - b.due_date) ELSE 0 END AS days_overdue,
	       b.match_status, b.match_notes, b.journal_entry_id, b.created_at,
	       (SELECT count(*) FROM documents d WHERE d.linked_type = 'bill' AND d.linked_id = b.id AND d.deleted_at IS NULL)::int AS document_count
	FROM bills b JOIN suppliers s ON s.id = b.supplier_id`

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	// status: a stored status, or open/outstanding (posted or part paid), or overdue (open and past due).
	status := web.QString(r, "status")
	supplier, err := web.QUUID(r, "supplier_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	dueFrom, err := web.QDate(r, "due_from", time.Time{})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	dueTo, err := web.QDate(r, "due_to", time.Time{})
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
	overdue := status == "overdue"
	if status == "overdue" || status == "outstanding" {
		status = "open"
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Bill], error) {
		rows, err := database.Collect[Bill](tx.Query(ctx, billSelect+`
			WHERE ($2 = '' OR b.status = $2 OR ($2 = 'open' AND b.status IN ('posted','partially_paid')))
			  AND ($3::uuid IS NULL OR b.supplier_id = $3)
			  AND (NOT $4 OR b.due_date < $1)
			  AND ($5::date = '0001-01-01' OR b.due_date <= $5)
			  AND ($8::date = '0001-01-01' OR b.due_date >= $8)
			  AND ($6::date = '0001-01-01' OR b.bill_date >= $6)
			  AND ($7::date = '0001-01-01' OR b.bill_date <= $7)
			ORDER BY b.bill_date DESC, b.number DESC LIMIT 500`, asOf, status, supplier, overdue, dueTo, from, to, dueFrom))
		return httpx.List[Bill]{Data: rows}, err
	})
}

// Load reads a bill with its lines.
func (s *Service) Load(ctx context.Context, tx pgx.Tx, id uuid.UUID, lock bool) (*Bill, error) {
	q := billSelect + ` WHERE b.id = $2`
	if lock {
		q += ` FOR UPDATE OF b`
	}
	b, err := database.One[Bill](tx.Query(ctx, q, web.Today(), id))
	if database.NotFound(err) {
		return nil, httpx.NotFound("bill")
	}
	if err != nil {
		return nil, err
	}
	b.Lines, err = database.Collect[doclines.Line](tx.Query(ctx, `
		SELECT l.id, l.line_no, l.product_id, l.purchase_order_line_id, l.description, l.quantity, l.unit_price_cents, l.discount_bp,
		       l.account_id, a.name AS account_name, l.tax_rate_id, t.rate_bp AS tax_rate_bp, l.subtotal_cents, l.tax_cents, l.total_cents,
		       l.cost_centre_id, l.project_id, l.job_id
		FROM bill_lines l JOIN accounts a ON a.id = l.account_id JOIN tax_rates t ON t.id = l.tax_rate_id
		WHERE l.bill_id = $1 ORDER BY l.line_no`, id))
	return &b, err
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Bill, error) {
		return h.svc.Load(ctx, tx, id, false)
	})
}

type BillInput struct {
	SupplierID        uuid.UUID        `json:"supplier_id"`
	SupplierReference *string          `json:"supplier_reference"`
	BillDate          web.Date         `json:"bill_date"`
	DueDate           web.Date         `json:"due_date"`
	Notes             *string          `json:"notes"`
	PricesIncludeTax  bool             `json:"prices_include_tax"`
	Lines             []doclines.Input `json:"lines"`
	Post              bool             `json:"post"`
	PurchaseOrderID   *uuid.UUID       `json:"-"`
	MatchStatus       *string          `json:"-"`
	MatchNotes        *string          `json:"-"`
}

func (in BillInput) Validate() map[string]string {
	v := validate.V{}
	if in.SupplierID == uuid.Nil {
		v.Add("supplier_id", "is required")
	}
	if in.BillDate.IsZero() {
		v.Add("bill_date", "is required")
	}
	if !in.DueDate.IsZero() && in.DueDate.Before(in.BillDate.Time) {
		v.Add("due_date", "cannot be before the bill date")
	}
	return v.Result()
}

func (s *Service) save(ctx context.Context, tx pgx.Tx, p *authz.Principal, id *uuid.UUID, in BillInput) (uuid.UUID, error) {
	var terms int
	err := tx.QueryRow(ctx, `SELECT payment_terms_days FROM suppliers WHERE id = $1 AND is_active`, in.SupplierID).Scan(&terms)
	if database.NotFound(err) {
		return uuid.Nil, httpx.Invalid(map[string]string{"supplier_id": "supplier not found or archived"})
	}
	if err != nil {
		return uuid.Nil, err
	}
	var ref *string
	if in.SupplierReference != nil && strings.TrimSpace(*in.SupplierReference) != "" {
		r := strings.TrimSpace(*in.SupplierReference)
		ref = &r
		var dup string
		err := tx.QueryRow(ctx, `SELECT number FROM bills WHERE supplier_id = $1 AND lower(supplier_reference) = lower($2) AND status <> 'void'
			AND ($3::uuid IS NULL OR id <> $3)`, in.SupplierID, r, id).Scan(&dup)
		if err == nil {
			return uuid.Nil, httpx.Conflict("duplicate_bill", "this supplier's invoice %s is already captured as %s", r, dup)
		}
		if !database.NotFound(err) {
			return uuid.Nil, err
		}
	}
	due := in.DueDate
	if due.IsZero() {
		due = web.D(in.BillDate.AddDate(0, 0, terms))
	}
	lines, totals, err := doclines.Price(ctx, tx, s.ledger, doclines.Purchases, in.PricesIncludeTax, in.Lines)
	if err != nil {
		return uuid.Nil, err
	}
	var billID uuid.UUID
	if id == nil {
		err = tx.QueryRow(ctx, `INSERT INTO bills (business_id, number, supplier_id, supplier_reference, purchase_order_id, status, bill_date, due_date,
			notes, prices_include_tax, subtotal_cents, tax_cents, total_cents, match_status, match_notes, created_by)
			VALUES ($1,$2,$3,$4,$5,'draft',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
			p.BusinessID, "DRAFT-"+strings.ToUpper(crypto.Token(5)), in.SupplierID, ref, in.PurchaseOrderID, in.BillDate, due, in.Notes,
			in.PricesIncludeTax, totals.Subtotal, totals.Tax, totals.Total, in.MatchStatus, in.MatchNotes, p.UserID).Scan(&billID)
	} else {
		billID = *id
		_, err = tx.Exec(ctx, `UPDATE bills SET supplier_id = $2, supplier_reference = $3, bill_date = $4, due_date = $5, notes = $6,
			prices_include_tax = $7, subtotal_cents = $8, tax_cents = $9, total_cents = $10 WHERE id = $1`,
			billID, in.SupplierID, ref, in.BillDate, due, in.Notes, in.PricesIncludeTax, totals.Subtotal, totals.Tax, totals.Total)
		if err == nil {
			_, err = tx.Exec(ctx, `DELETE FROM bill_lines WHERE bill_id = $1`, billID)
		}
	}
	if err != nil {
		return uuid.Nil, err
	}
	for _, l := range lines {
		if _, err := tx.Exec(ctx, `INSERT INTO bill_lines (business_id, bill_id, line_no, product_id, purchase_order_line_id, description, quantity,
			unit_price_cents, discount_bp, account_id, tax_rate_id, subtotal_cents, tax_cents, total_cents, cost_centre_id, project_id, job_id)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
			p.BusinessID, billID, l.LineNo, l.ProductID, l.PurchaseOrderLineID, l.Description, l.Quantity, l.UnitPriceCents, l.DiscountBP,
			l.AccountID, l.TaxRateID, l.SubtotalCents, l.TaxCents, l.TotalCents, l.CostCentreID, l.ProjectID, l.JobID); err != nil {
			return uuid.Nil, err
		}
	}
	return billID, nil
}

// Create saves a bill and, if in.Post, posts it. Procurement calls this to bill a purchase order.
func (s *Service) Create(ctx context.Context, tx pgx.Tx, p *authz.Principal, in BillInput) (*Bill, error) {
	id, err := s.save(ctx, tx, p, nil, in)
	if err != nil {
		return nil, err
	}
	if err := audit.Record(ctx, tx, "bill.create", "bill", id.String(), nil, in); err != nil {
		return nil, err
	}
	if in.Post {
		return s.Post(ctx, tx, p, id)
	}
	return s.Load(ctx, tx, id, false)
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in BillInput) (*Bill, error) {
		return h.svc.Create(ctx, tx, p, in)
	})
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in BillInput) (*Bill, error) {
		cur, err := h.svc.Load(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if cur.Status != "draft" {
			return nil, httpx.Conflict("not_draft", "only draft bills can be edited; void and recapture instead")
		}
		if cur.PurchaseOrderID != nil {
			return nil, httpx.Conflict("po_bill", "this bill was created from a purchase order; delete it and bill the order again")
		}
		if _, err := h.svc.save(ctx, tx, p, &id, in); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "bill.update", "bill", id.String(), cur, in); err != nil {
			return nil, err
		}
		if in.Post {
			return h.svc.Post(ctx, tx, p, id)
		}
		return h.svc.Load(ctx, tx, id, false)
	})
}

func (h *Handler) deleteDraft(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, http.StatusNoContent, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		cur, err := h.svc.Load(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if cur.Status != "draft" {
			return nil, httpx.Conflict("not_draft", "only drafts can be deleted; void posted bills")
		}
		for _, l := range cur.Lines {
			if l.PurchaseOrderLineID != nil {
				if _, err := tx.Exec(ctx, `UPDATE purchase_order_lines SET quantity_billed = greatest(quantity_billed - $2::numeric, 0) WHERE id = $1`, l.PurchaseOrderLineID, l.Quantity); err != nil {
					return nil, err
				}
			}
		}
		if _, err := tx.Exec(ctx, `DELETE FROM bills WHERE id = $1`, id); err != nil {
			return nil, err
		}
		return nil, audit.Record(ctx, tx, "bill.delete_draft", "bill", id.String(), cur, nil)
	})
}

func (h *Handler) post(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Bill, error) {
		return h.svc.Post(ctx, tx, p, id)
	})
}

// Post numbers a draft bill and posts it to accounts payable.
func (s *Service) Post(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID) (*Bill, error) {
	b, err := s.Load(ctx, tx, id, true)
	if err != nil {
		return nil, err
	}
	if b.Status != "draft" {
		return nil, httpx.Conflict("already_posted", "bill %s is already %s", b.Number, b.Status)
	}
	number, _, err := numbering.Next(ctx, tx, p.BusinessID, "BILL")
	if err != nil {
		return nil, err
	}
	memo := number + " " + b.SupplierName
	if b.SupplierReference != nil {
		memo += " (" + *b.SupplierReference + ")"
	}
	jl, err := doclines.Journal(ctx, tx, s.ledger, doclines.Purchases, b.Lines, doclines.Totals{Subtotal: b.SubtotalCents, Tax: b.TaxCents, Total: b.TotalCents}, b.SupplierID, memo)
	if err != nil {
		return nil, err
	}
	e, err := s.ledger.Post(ctx, tx, ledger.EntryInput{Date: b.BillDate.Time, Reference: number, Description: "Bill " + memo,
		SourceType: "bill", SourceID: &id, Lines: jl})
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `UPDATE bills SET status = 'posted', number = $2, journal_entry_id = $3, posted_at = now() WHERE id = $1`, id, number, e.ID); err != nil {
		return nil, err
	}
	if err := audit.Record(ctx, tx, "bill.post", "bill", id.String(), nil, map[string]any{"number": number, "total_cents": b.TotalCents}); err != nil {
		return nil, err
	}
	return s.Load(ctx, tx, id, false)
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
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in VoidInput) (*Bill, error) {
		b, err := h.svc.Load(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if b.Status == "draft" || b.Status == "void" {
			return nil, httpx.Conflict("not_posted", "only posted bills can be voided")
		}
		if b.AmountPaidCents > 0 {
			return nil, httpx.Conflict("has_payments", "reverse the payments on %s before voiding it", b.Number)
		}
		date := in.Date.Time
		if date.IsZero() {
			date = web.Today()
			if date.Before(b.BillDate.Time) {
				date = b.BillDate.Time
			}
		}
		rev, err := h.svc.ledger.Reverse(ctx, tx, *b.JournalEntryID, date, "void bill "+b.Number+": "+in.Reason, "bill_void")
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE bills SET status = 'void', void_journal_entry_id = $2, voided_at = now() WHERE id = $1`, id, rev.ID); err != nil {
			return nil, err
		}
		for _, l := range b.Lines {
			if l.PurchaseOrderLineID != nil {
				if _, err := tx.Exec(ctx, `UPDATE purchase_order_lines SET quantity_billed = greatest(quantity_billed - $2::numeric, 0) WHERE id = $1`, l.PurchaseOrderLineID, l.Quantity); err != nil {
					return nil, err
				}
			}
		}
		if err := audit.Record(ctx, tx, "bill.void", "bill", id.String(), map[string]string{"status": b.Status}, map[string]any{"reason": in.Reason}); err != nil {
			return nil, err
		}
		return h.svc.Load(ctx, tx, id, false)
	})
}

// ---- direct transactions ---------------------------------------------------------------------

type Transaction struct {
	ID                uuid.UUID  `json:"id" db:"id"`
	Kind              string     `json:"kind" db:"kind"`
	TxnDate           web.Date   `json:"txn_date" db:"txn_date"`
	BankAccountID     uuid.UUID  `json:"bank_account_id" db:"bank_account_id"`
	BankAccountName   string     `json:"bank_account_name" db:"bank_account_name"`
	AccountID         uuid.UUID  `json:"account_id" db:"account_id"`
	AccountName       string     `json:"account_name" db:"account_name"`
	TaxRateID         uuid.UUID  `json:"tax_rate_id" db:"tax_rate_id"`
	ContactName       *string    `json:"contact_name" db:"contact_name"`
	CustomerID        *uuid.UUID `json:"customer_id" db:"customer_id"`
	SupplierID        *uuid.UUID `json:"supplier_id" db:"supplier_id"`
	Description       string     `json:"description" db:"description"`
	Reference         *string    `json:"reference" db:"reference"`
	TotalCents        int64      `json:"total_cents" db:"total_cents"`
	TaxCents          int64      `json:"tax_cents" db:"tax_cents"`
	CostCentreID      *uuid.UUID `json:"cost_centre_id" db:"cost_centre_id"`
	ProjectID         *uuid.UUID `json:"project_id" db:"project_id"`
	JobID             *uuid.UUID `json:"job_id" db:"job_id"`
	BankTransactionID *uuid.UUID `json:"bank_transaction_id" db:"bank_transaction_id"`
	ReceiptDocumentID *uuid.UUID `json:"receipt_document_id" db:"receipt_document_id"`
	JournalEntryID    uuid.UUID  `json:"journal_entry_id" db:"journal_entry_id"`
	Status            string     `json:"status" db:"status"`
	CreatedAt         time.Time  `json:"created_at" db:"created_at"`
}

const txnSelect = `
	SELECT t.id, t.kind, t.txn_date, t.bank_account_id, ba.name AS bank_account_name, t.account_id, a.name AS account_name, t.tax_rate_id,
	       t.contact_name, t.customer_id, t.supplier_id, t.description, t.reference, t.total_cents, t.tax_cents, t.cost_centre_id,
	       t.project_id, t.job_id, t.bank_transaction_id, t.receipt_document_id, t.journal_entry_id, t.status, t.created_at
	FROM transactions t JOIN bank_accounts ba ON ba.id = t.bank_account_id JOIN accounts a ON a.id = t.account_id`

func (h *Handler) listTransactions(w http.ResponseWriter, r *http.Request) {
	kind := web.QString(r, "kind")
	from, err := web.QDate(r, "from", time.Time{})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	to, err := web.QDate(r, "to", time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC))
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Transaction], error) {
		rows, err := database.Collect[Transaction](tx.Query(ctx, txnSelect+`
			WHERE ($1 = '' OR t.kind = $1) AND t.txn_date BETWEEN $2 AND $3 ORDER BY t.txn_date DESC, t.created_at DESC LIMIT 500`, kind, from, to))
		return httpx.List[Transaction]{Data: rows}, err
	})
}

type TransactionInput struct {
	Kind              string     `json:"kind"`
	TxnDate           web.Date   `json:"txn_date"`
	BankAccountID     uuid.UUID  `json:"bank_account_id"`
	AccountID         uuid.UUID  `json:"account_id"`
	TaxRateID         *uuid.UUID `json:"tax_rate_id"`
	ContactName       *string    `json:"contact_name"`
	CustomerID        *uuid.UUID `json:"customer_id"`
	SupplierID        *uuid.UUID `json:"supplier_id"`
	Description       string     `json:"description"`
	Reference         *string    `json:"reference"`
	TotalCents        int64      `json:"total_cents"`
	CostCentreID      *uuid.UUID `json:"cost_centre_id"`
	ProjectID         *uuid.UUID `json:"project_id"`
	JobID             *uuid.UUID `json:"job_id"`
	ReceiptDocumentID *uuid.UUID `json:"receipt_document_id"`
	BankTransactionID *uuid.UUID `json:"-"`
}

func (in TransactionInput) Validate() map[string]string {
	v := validate.V{}
	v.OneOf("kind", in.Kind, "income", "expense")
	if in.TxnDate.IsZero() {
		v.Add("txn_date", "is required")
	}
	if in.BankAccountID == uuid.Nil {
		v.Add("bank_account_id", "is required")
	}
	if in.AccountID == uuid.Nil {
		v.Add("account_id", "is required")
	}
	v.Required("description", in.Description)
	v.Positive("total_cents", in.TotalCents)
	return v.Result()
}

// BankLedgerAccount returns the ledger account behind a bank account.
func BankLedgerAccount(ctx context.Context, tx pgx.Tx, bankAccountID uuid.UUID) (uuid.UUID, string, error) {
	var id uuid.UUID
	var name string
	err := tx.QueryRow(ctx, `SELECT ledger_account_id, name FROM bank_accounts WHERE id = $1 AND is_active`, bankAccountID).Scan(&id, &name)
	if database.NotFound(err) {
		return id, name, httpx.Invalid(map[string]string{"bank_account_id": "bank account not found or archived"})
	}
	return id, name, err
}

// CreateTransaction records direct income or spend and posts it. Reconciliation calls this to
// categorise a bank line.
func (s *Service) CreateTransaction(ctx context.Context, tx pgx.Tx, p *authz.Principal, in TransactionInput) (*Transaction, error) {
	bankLedger, _, err := BankLedgerAccount(ctx, tx, in.BankAccountID)
	if err != nil {
		return nil, err
	}
	acct, err := s.ledger.AccountInfo(ctx, tx, in.AccountID)
	if err != nil {
		return nil, err
	}
	if !acct.IsActive {
		return nil, httpx.Invalid(map[string]string{"account_id": acct.Name + " is archived"})
	}
	if acct.Subtype == "bank" || acct.Subtype == "receivable" || acct.Subtype == "payable" {
		return nil, httpx.Invalid(map[string]string{"account_id": "use a payment or transfer for " + acct.Name})
	}
	if in.TaxRateID == nil {
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `SELECT CASE WHEN b.vat_registered AND $1 IN ('revenue','expense') THEN (SELECT id FROM tax_rates WHERE code = 'STD')
			ELSE (SELECT id FROM tax_rates WHERE code = 'NONE') END FROM businesses b WHERE b.id = app_business_id()`, acct.Type).Scan(&id); err != nil {
			return nil, err
		}
		in.TaxRateID = &id
	}
	rate, err := s.ledger.TaxRateFor(ctx, tx, *in.TaxRateID)
	if err != nil {
		return nil, err
	}
	tax := money.TaxFromInclusive(in.TotalCents, rate.RateBP)
	net := in.TotalCents - tax
	vatKey := ledger.KeyVATInput
	if in.Kind == "income" {
		vatKey = ledger.KeyVATOutput
	}
	vatAcct, err := s.ledger.SystemAccount(ctx, tx, vatKey)
	if err != nil {
		return nil, err
	}
	desc := strings.TrimSpace(in.Description)
	rid := rate.ID
	cat := ledger.LineInput{AccountID: acct.ID, Description: desc, TaxRateID: &rid, CostCentreID: in.CostCentreID, ProjectID: in.ProjectID,
		JobID: in.JobID, CustomerID: in.CustomerID, SupplierID: in.SupplierID}
	vat := ledger.LineInput{AccountID: vatAcct, Description: "VAT", TaxRateID: &rid}
	bank := ledger.LineInput{AccountID: bankLedger, Description: desc}
	if in.Kind == "expense" {
		cat.Debit, vat.Debit, bank.Credit = net, tax, in.TotalCents
	} else {
		cat.Credit, vat.Credit, bank.Debit = net, tax, in.TotalCents
	}
	id := uuid.New()
	ref := ""
	if in.Reference != nil {
		ref = strings.TrimSpace(*in.Reference)
	}
	e, err := s.ledger.Post(ctx, tx, ledger.EntryInput{Date: in.TxnDate.Time, Description: strings.ToUpper(in.Kind[:1]) + in.Kind[1:] + ": " + desc,
		SourceType: "transaction", SourceID: &id, Lines: []ledger.LineInput{bank, cat, vat}})
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO transactions (id, business_id, kind, txn_date, bank_account_id, account_id, tax_rate_id, contact_name,
		customer_id, supplier_id, description, reference, total_cents, tax_cents, cost_centre_id, project_id, job_id, bank_transaction_id,
		receipt_document_id, journal_entry_id, created_by)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,nullif($12,''),$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
		id, p.BusinessID, in.Kind, in.TxnDate, in.BankAccountID, acct.ID, rate.ID, in.ContactName, in.CustomerID, in.SupplierID, desc, ref,
		in.TotalCents, tax, in.CostCentreID, in.ProjectID, in.JobID, in.BankTransactionID, in.ReceiptDocumentID, e.ID, p.UserID); err != nil {
		return nil, err
	}
	if in.ReceiptDocumentID != nil {
		if _, err := tx.Exec(ctx, `UPDATE documents SET linked_type = 'transaction', linked_id = $2 WHERE id = $1`, in.ReceiptDocumentID, id); err != nil {
			return nil, err
		}
	}
	if err := audit.Record(ctx, tx, "transaction.create", "transaction", id.String(), nil, in); err != nil {
		return nil, err
	}
	t, err := database.One[Transaction](tx.Query(ctx, txnSelect+` WHERE t.id = $1`, id))
	return &t, err
}

func (h *Handler) createTransaction(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in TransactionInput) (*Transaction, error) {
		return h.svc.CreateTransaction(ctx, tx, p, in)
	})
}

func (h *Handler) reverseTransaction(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in VoidInput) (*Transaction, error) {
		t, err := database.One[Transaction](tx.Query(ctx, txnSelect+` WHERE t.id = $1 FOR UPDATE OF t`, id))
		if database.NotFound(err) {
			return nil, httpx.NotFound("transaction")
		}
		if err != nil {
			return nil, err
		}
		if t.Status != "posted" {
			return nil, httpx.Conflict("already_reversed", "this transaction is already reversed")
		}
		var reconciled bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM reconciliation_matches m JOIN journal_lines l ON l.id = m.journal_line_id
			WHERE l.journal_entry_id = $1 AND m.unmatched_at IS NULL)`, t.JournalEntryID).Scan(&reconciled); err != nil {
			return nil, err
		}
		if reconciled {
			return nil, httpx.Conflict("reconciled", "unmatch this transaction from its bank line before reversing it")
		}
		rev, err := h.svc.ledger.Reverse(ctx, tx, t.JournalEntryID, in.Date.Time, in.Reason, "reversal")
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE transactions SET status = 'reversed', reversal_entry_id = $2 WHERE id = $1`, id, rev.ID); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "transaction.reverse", "transaction", id.String(), nil, map[string]any{"reason": in.Reason}); err != nil {
			return nil, err
		}
		t.Status = "reversed"
		return &t, nil
	})
}
