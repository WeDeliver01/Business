// Package reconciliation links imported bank statement lines to ledger lines on the bank's
// ledger account. It never edits a posted journal: matching writes reconciliation_matches
// rows, and unmatching stamps them. Creating a payment, a categorised transaction or a
// transfer from a bank line posts a new entry through the ledger service and then matches it.
package reconciliation

import (
	"context"
	"net/http"
	"regexp"
	"sort"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/banking"
	"github.com/wedeliver01/business-os/services/api/internal/business"
	"github.com/wedeliver01/business-os/services/api/internal/expenses"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/payments"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct {
	db       *database.DB
	ledger   *ledger.Service
	payments *payments.Service
	expenses *expenses.Service
}

func NewHandler(db *database.DB, l *ledger.Service, p *payments.Service, e *expenses.Service) *Handler {
	return &Handler{db: db, ledger: l, payments: p, expenses: e}
}

func (h *Handler) Routes(r chi.Router) {
	manage := authz.Require(authz.ReconciliationManage)
	r.With(manage).Get("/bank-transactions/{id}/suggestions", h.suggestions)
	r.With(manage).Post("/reconciliation", h.reconcile)
	r.With(manage).Post("/reconciliation/{id}/unmatch", h.unmatch)
	r.With(authz.Require(authz.BankingView)).Get("/reconciliation/status", h.status)
}

// ---- suggestions -----------------------------------------------------------------------------

type LedgerCandidate struct {
	JournalLineID  uuid.UUID `json:"journal_line_id" db:"journal_line_id"`
	JournalEntryID uuid.UUID `json:"journal_entry_id" db:"journal_entry_id"`
	Reference      string    `json:"reference" db:"reference"`
	EntryDate      web.Date  `json:"entry_date" db:"entry_date"`
	Description    string    `json:"description" db:"description"`
	SourceType     string    `json:"source_type" db:"source_type"`
	AmountCents    int64     `json:"amount_cents" db:"amount_cents"`
	Score          int       `json:"score" db:"-"`
	Reason         string    `json:"reason" db:"-"`
}

type DocumentCandidate struct {
	Kind         string    `json:"kind" db:"kind"`
	ID           uuid.UUID `json:"id" db:"id"`
	Number       string    `json:"number" db:"number"`
	ContactID    uuid.UUID `json:"contact_id" db:"contact_id"`
	ContactName  string    `json:"contact_name" db:"contact_name"`
	DueDate      web.Date  `json:"due_date" db:"due_date"`
	BalanceCents int64     `json:"balance_cents" db:"balance_cents"`
	Score        int       `json:"score" db:"-"`
	Reason       string    `json:"reason" db:"-"`
}

type CategoryCandidate struct {
	AccountID   uuid.UUID  `json:"account_id" db:"account_id"`
	AccountCode string     `json:"account_code" db:"account_code"`
	AccountName string     `json:"account_name" db:"account_name"`
	TaxRateID   uuid.UUID  `json:"tax_rate_id" db:"tax_rate_id"`
	ContactName *string    `json:"contact_name" db:"contact_name"`
	SupplierID  *uuid.UUID `json:"supplier_id" db:"supplier_id"`
	CustomerID  *uuid.UUID `json:"customer_id" db:"customer_id"`
	Times       int        `json:"times_used" db:"times_used"`
}

type Suggestions struct {
	BankTransaction *banking.Transaction `json:"bank_transaction"`
	LedgerMatches   []LedgerCandidate    `json:"ledger_matches"`
	Documents       []DocumentCandidate  `json:"documents"`
	Categories      []CategoryCandidate  `json:"categories"`
}

var wordRE = regexp.MustCompile(`[A-Za-z]{3,}`)

// descriptionKey reduces a statement description to its first two alphabetic words, which is
// stable across months for the same counterparty ("DEBIT ORDER TELKOM 0012345" → "debit order").
// Bank prefixes such as "POS PURCHASE" are dropped first so the merchant name remains.
func descriptionKey(s string) string {
	words := wordRE.FindAllString(strings.ToLower(s), -1)
	skip := map[string]bool{"pos": true, "purchase": true, "debit": true, "order": true, "payment": true, "eft": true, "credit": true,
		"transfer": true, "immediate": true, "fnb": true, "app": true, "from": true, "card": true, "int": true, "ref": true, "and": true, "the": true}
	var keep []string
	for _, w := range words {
		if !skip[w] {
			keep = append(keep, w)
		}
		if len(keep) == 2 {
			break
		}
	}
	if len(keep) == 0 {
		return ""
	}
	return strings.Join(keep, " ")
}

func abs(n int64) int64 {
	if n < 0 {
		return -n
	}
	return n
}

func (h *Handler) suggestions(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Suggestions, error) {
		bt, err := banking.LoadTransaction(ctx, tx, id, false)
		if err != nil {
			return nil, err
		}
		settings, err := business.LoadSettings(ctx, tx)
		if err != nil {
			return nil, err
		}
		window := settings.BankMatchWindowDays
		bankLedger, _, err := expenses.BankLedgerAccount(ctx, tx, bt.BankAccountID)
		if err != nil {
			return nil, err
		}
		out := &Suggestions{BankTransaction: bt, LedgerMatches: []LedgerCandidate{}, Documents: []DocumentCandidate{}, Categories: []CategoryCandidate{}}
		text := strings.ToUpper(bt.Description + " " + deref(bt.Reference))

		// 1. Ledger lines already posted to this bank account for the same amount, near the date.
		cands, err := database.Collect[LedgerCandidate](tx.Query(ctx, unmatchedLinesSQL+`
			AND (l.debit_cents - l.credit_cents) = $2 AND e.entry_date BETWEEN $3::date - $4::int AND $3::date + $4::int
			ORDER BY abs(e.entry_date - $3::date) LIMIT 20`, bankLedger, bt.AmountCents, bt.TxnDate, window))
		if err != nil {
			return nil, err
		}
		for i := range cands {
			c := &cands[i]
			days := abs(int64(c.EntryDate.Sub(bt.TxnDate.Time).Hours() / 24))
			c.Score, c.Reason = 80-int(days)*5, "same amount"
			if days == 0 {
				c.Reason = "same amount and date"
			}
			if c.Reference != "" && strings.Contains(text, strings.ToUpper(c.Reference)) {
				c.Score, c.Reason = c.Score+20, c.Reason+", reference on statement"
			}
		}
		sort.SliceStable(cands, func(i, j int) bool { return cands[i].Score > cands[j].Score })
		out.LedgerMatches = cands

		// 2. Open invoices (money in) or bills (money out) by exact balance or by number on the statement.
		docSQL := `SELECT 'invoice' AS kind, i.id, i.number, i.customer_id AS contact_id, c.name AS contact_name, i.due_date,
			          i.total_cents - i.amount_paid_cents AS balance_cents
			   FROM invoices i JOIN customers c ON c.id = i.customer_id
			   WHERE i.status IN ('issued','partially_paid','overdue') AND i.total_cents > i.amount_paid_cents
			     AND (i.total_cents - i.amount_paid_cents = $1 OR position(upper(i.number) in $2) > 0
			          OR (i.reference IS NOT NULL AND length(i.reference) >= 4 AND position(upper(i.reference) in $2) > 0))
			   ORDER BY i.due_date LIMIT 20`
		amount := bt.AmountCents
		if amount < 0 {
			amount = -amount
			docSQL = `SELECT 'bill' AS kind, b.id, b.number, b.supplier_id AS contact_id, s.name AS contact_name, b.due_date,
			            b.total_cents - b.amount_paid_cents AS balance_cents
			     FROM bills b JOIN suppliers s ON s.id = b.supplier_id
			     WHERE b.status IN ('posted','partially_paid','overdue') AND b.total_cents > b.amount_paid_cents
			       AND (b.total_cents - b.amount_paid_cents = $1 OR position(upper(b.number) in $2) > 0
			            OR (b.supplier_reference IS NOT NULL AND length(b.supplier_reference) >= 4 AND position(upper(b.supplier_reference) in $2) > 0))
			     ORDER BY b.due_date LIMIT 20`
		}
		docs, err := database.Collect[DocumentCandidate](tx.Query(ctx, docSQL, amount, text))
		if err != nil {
			return nil, err
		}
		for i := range docs {
			d := &docs[i]
			named := strings.Contains(text, strings.ToUpper(d.Number))
			nameHit := len(d.ContactName) >= 4 && strings.Contains(text, strings.ToUpper(firstWord(d.ContactName)))
			switch {
			case d.BalanceCents == amount && named:
				d.Score, d.Reason = 100, "number on statement and balance matches"
			case d.BalanceCents == amount && nameHit:
				d.Score, d.Reason = 90, "balance matches and contact named"
			case d.BalanceCents == amount:
				d.Score, d.Reason = 70, "balance matches"
			case named:
				d.Score, d.Reason = 60, "number on statement (part payment)"
			default:
				d.Score, d.Reason = 40, "reference on statement"
			}
		}
		sort.SliceStable(docs, func(i, j int) bool { return docs[i].Score > docs[j].Score })
		out.Documents = docs

		// 3. How similar statement lines were categorised before.
		if key := descriptionKey(bt.Description); key != "" {
			kind := "income"
			if bt.AmountCents < 0 {
				kind = "expense"
			}
			cats, err := database.Collect[CategoryCandidate](tx.Query(ctx, `
				SELECT t.account_id, a.code AS account_code, a.name AS account_name, t.tax_rate_id,
				       (array_agg(t.contact_name ORDER BY t.created_at DESC))[1] AS contact_name,
				       (array_agg(t.supplier_id ORDER BY t.created_at DESC))[1] AS supplier_id,
				       (array_agg(t.customer_id ORDER BY t.created_at DESC))[1] AS customer_id, count(*)::int AS times_used
				FROM transactions t JOIN bank_transactions b ON b.id = t.bank_transaction_id JOIN accounts a ON a.id = t.account_id
				WHERE t.status = 'posted' AND t.kind = $1 AND a.is_active AND lower(b.description) LIKE '%' || $2 || '%'
				GROUP BY t.account_id, a.code, a.name, t.tax_rate_id ORDER BY count(*) DESC LIMIT 3`, kind, key))
			if err != nil {
				return nil, err
			}
			out.Categories = cats
		}
		return out, nil
	})
}

func firstWord(s string) string {
	if f := strings.Fields(s); len(f) > 0 {
		return f[0]
	}
	return s
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// unmatchedLinesSQL selects bank-ledger lines with no active match, excluding entries that were
// reversed (and the reversals themselves): those pairs net to zero and never reach the bank.
const unmatchedLinesSQL = `
	SELECT l.id AS journal_line_id, e.id AS journal_entry_id, e.reference, e.entry_date, coalesce(l.description, e.description) AS description,
	       e.source_type, l.debit_cents - l.credit_cents AS amount_cents
	FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
	WHERE l.account_id = $1 AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL AND e.source_type <> 'opening_balance'
	  AND NOT EXISTS (SELECT 1 FROM reconciliation_matches m WHERE m.journal_line_id = l.id AND m.unmatched_at IS NULL)`

// ---- reconcile -------------------------------------------------------------------------------

type ReconcileInput struct {
	BankTransactionID uuid.UUID `json:"bank_transaction_id"`
	Action            string    `json:"action"`

	// match
	JournalLineIDs []uuid.UUID `json:"journal_line_ids"`

	// receive_payment / make_payment
	CustomerID  *uuid.UUID            `json:"customer_id"`
	SupplierID  *uuid.UUID            `json:"supplier_id"`
	Allocations []payments.Allocation `json:"allocations"`
	Method      string                `json:"method"`

	// categorize
	AccountID         *uuid.UUID `json:"account_id"`
	TaxRateID         *uuid.UUID `json:"tax_rate_id"`
	ContactName       *string    `json:"contact_name"`
	Description       *string    `json:"description"`
	CostCentreID      *uuid.UUID `json:"cost_centre_id"`
	ProjectID         *uuid.UUID `json:"project_id"`
	JobID             *uuid.UUID `json:"job_id"`
	ReceiptDocumentID *uuid.UUID `json:"receipt_document_id"`

	// transfer
	CounterpartBankAccountID *uuid.UUID `json:"counterpart_bank_account_id"`
}

func (in ReconcileInput) Validate() map[string]string {
	v := validate.V{}
	if in.BankTransactionID == uuid.Nil {
		v.Add("bank_transaction_id", "is required")
	}
	v.OneOf("action", in.Action, "match", "receive_payment", "make_payment", "categorize", "transfer")
	switch in.Action {
	case "match":
		if len(in.JournalLineIDs) == 0 {
			v.Add("journal_line_ids", "choose at least one ledger line")
		}
	case "receive_payment":
		if in.CustomerID == nil {
			v.Add("customer_id", "is required")
		}
	case "make_payment":
		if in.SupplierID == nil {
			v.Add("supplier_id", "is required")
		}
	case "categorize":
		if in.AccountID == nil {
			v.Add("account_id", "is required")
		}
	case "transfer":
		if in.CounterpartBankAccountID == nil {
			v.Add("counterpart_bank_account_id", "is required")
		}
	}
	return v.Result()
}

type Result struct {
	BankTransaction *banking.Transaction `json:"bank_transaction"`
	JournalEntryIDs []uuid.UUID          `json:"journal_entry_ids"`
	PaymentID       *uuid.UUID           `json:"payment_id,omitempty"`
	TransactionID   *uuid.UUID           `json:"transaction_id,omitempty"`
}

func (h *Handler) reconcile(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ReconcileInput) (*Result, error) {
		bt, err := banking.LoadTransaction(ctx, tx, in.BankTransactionID, true)
		if err != nil {
			return nil, err
		}
		if bt.Status != "unreconciled" {
			return nil, httpx.Conflict("not_unreconciled", "this bank line is already %s", bt.Status)
		}
		bankLedger, _, err := expenses.BankLedgerAccount(ctx, tx, bt.BankAccountID)
		if err != nil {
			return nil, err
		}
		res := &Result{}
		var entryID uuid.UUID
		matchType := "existing"
		amount := abs(bt.AmountCents)
		btID := bt.ID

		switch in.Action {
		case "match":
		case "receive_payment", "make_payment":
			if in.Action == "receive_payment" && bt.AmountCents < 0 || in.Action == "make_payment" && bt.AmountCents > 0 {
				return nil, httpx.Invalid(map[string]string{"action": "the bank line's direction does not fit this action"})
			}
			dir := "received"
			if in.Action == "make_payment" {
				dir = "made"
			}
			pay, err := h.payments.Record(ctx, tx, p, payments.Input{Direction: dir, PaymentDate: bt.TxnDate, BankAccountID: bt.BankAccountID,
				CustomerID: in.CustomerID, SupplierID: in.SupplierID, AmountCents: amount, Method: in.Method, Reference: reference(bt),
				Allocations: in.Allocations, BankTransactionID: &btID})
			if err != nil {
				return nil, err
			}
			entryID, matchType, res.PaymentID = pay.JournalEntryID, "payment", &pay.ID
		case "categorize":
			kind := "income"
			if bt.AmountCents < 0 {
				kind = "expense"
			}
			desc := bt.Description
			if in.Description != nil && strings.TrimSpace(*in.Description) != "" {
				desc = *in.Description
			}
			t, err := h.expenses.CreateTransaction(ctx, tx, p, expenses.TransactionInput{Kind: kind, TxnDate: bt.TxnDate, BankAccountID: bt.BankAccountID,
				AccountID: *in.AccountID, TaxRateID: in.TaxRateID, ContactName: in.ContactName, CustomerID: in.CustomerID, SupplierID: in.SupplierID,
				Description: desc, Reference: reference(bt), TotalCents: amount, CostCentreID: in.CostCentreID, ProjectID: in.ProjectID,
				JobID: in.JobID, ReceiptDocumentID: in.ReceiptDocumentID, BankTransactionID: &btID})
			if err != nil {
				return nil, err
			}
			entryID, matchType, res.TransactionID = t.JournalEntryID, "transaction", &t.ID
		case "transfer":
			if *in.CounterpartBankAccountID == bt.BankAccountID {
				return nil, httpx.Invalid(map[string]string{"counterpart_bank_account_id": "choose a different account"})
			}
			other, otherName, err := expenses.BankLedgerAccount(ctx, tx, *in.CounterpartBankAccountID)
			if err != nil {
				return nil, err
			}
			here := ledger.LineInput{AccountID: bankLedger, Description: bt.Description}
			there := ledger.LineInput{AccountID: other, Description: "Transfer: " + bt.BankAccountName}
			if bt.AmountCents > 0 {
				here.Debit, there.Credit = amount, amount
			} else {
				here.Credit, there.Debit = amount, amount
			}
			e, err := h.ledger.Post(ctx, tx, ledger.EntryInput{Date: bt.TxnDate.Time, Description: "Transfer between " + bt.BankAccountName + " and " + otherName,
				SourceType: "bank", SourceID: &btID, Lines: []ledger.LineInput{here, there}})
			if err != nil {
				return nil, err
			}
			entryID, matchType = e.ID, "transfer"
		}

		lineIDs := in.JournalLineIDs
		if in.Action != "match" {
			var lid uuid.UUID
			if err := tx.QueryRow(ctx, `SELECT id FROM journal_lines WHERE journal_entry_id = $1 AND account_id = $2 ORDER BY line_no LIMIT 1`,
				entryID, bankLedger).Scan(&lid); err != nil {
				return nil, err
			}
			lineIDs = []uuid.UUID{lid}
		}
		entries, err := h.match(ctx, tx, p, bt, bankLedger, lineIDs, matchType)
		if err != nil {
			return nil, err
		}
		res.JournalEntryIDs = entries
		if err := audit.Record(ctx, tx, "bank.reconcile", "bank_transaction", bt.ID.String(), nil,
			map[string]any{"action": in.Action, "journal_entry_ids": entries}); err != nil {
			return nil, err
		}
		res.BankTransaction, err = banking.LoadTransaction(ctx, tx, bt.ID, false)
		return res, err
	})
}

func reference(bt *banking.Transaction) *string {
	if bt.Reference != nil && *bt.Reference != "" {
		return bt.Reference
	}
	d := bt.Description
	if len(d) > 60 {
		d = d[:60]
	}
	return &d
}

// match checks that every line sits on this bank's ledger account, is unmatched and not part of
// a reversed pair, and that together they equal the statement amount; then records the matches.
func (h *Handler) match(ctx context.Context, tx pgx.Tx, p *authz.Principal, bt *banking.Transaction, bankLedger uuid.UUID,
	lineIDs []uuid.UUID, matchType string) ([]uuid.UUID, error) {
	seen := map[uuid.UUID]bool{}
	for _, id := range lineIDs {
		if seen[id] {
			return nil, httpx.Invalid(map[string]string{"journal_line_ids": "a ledger line is listed twice"})
		}
		seen[id] = true
	}
	lines, err := database.Collect[LedgerCandidate](tx.Query(ctx, unmatchedLinesSQL+` AND l.id = ANY($2) FOR UPDATE OF l`, bankLedger, lineIDs))
	if err != nil {
		return nil, err
	}
	if len(lines) != len(lineIDs) {
		return nil, httpx.Invalid(map[string]string{"journal_line_ids": "each line must be an unmatched, unreversed line on " + bt.BankAccountName + "'s ledger account"})
	}
	var sum int64
	entrySet := map[uuid.UUID]bool{}
	var entries []uuid.UUID
	for _, l := range lines {
		sum += l.AmountCents
		if !entrySet[l.JournalEntryID] {
			entrySet[l.JournalEntryID] = true
			entries = append(entries, l.JournalEntryID)
		}
	}
	if sum != bt.AmountCents {
		return nil, httpx.Unprocessable("amount_mismatch", "the ledger lines total %s but the bank line is %s", money.Format(sum), money.Format(bt.AmountCents))
	}
	for _, l := range lines {
		if _, err := tx.Exec(ctx, `INSERT INTO reconciliation_matches (business_id, bank_transaction_id, journal_line_id, amount_cents, match_type, matched_by)
			VALUES ($1,$2,$3,$4,$5,$6)`, p.BusinessID, bt.ID, l.JournalLineID, l.AmountCents, matchType, p.UserID); err != nil {
			if database.IsUnique(err, "reconciliation_active_line_idx") {
				return nil, httpx.Conflict("already_matched", "a ledger line was matched by someone else; refresh and try again")
			}
			return nil, err
		}
	}
	if _, err := tx.Exec(ctx, `UPDATE bank_transactions SET status = 'reconciled' WHERE id = $1`, bt.ID); err != nil {
		return nil, err
	}
	return entries, nil
}

// ---- unmatch ---------------------------------------------------------------------------------

func (h *Handler) unmatch(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*banking.Transaction, error) {
		bt, err := banking.LoadTransaction(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if bt.Status != "reconciled" {
			return nil, httpx.Conflict("not_reconciled", "this bank line is not reconciled")
		}
		var closed bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM accounting_periods WHERE status = 'closed' AND $1 BETWEEN start_date AND end_date)`,
			bt.TxnDate).Scan(&closed); err != nil {
			return nil, err
		}
		if closed {
			return nil, httpx.Conflict("period_closed", "the period containing this bank line is closed; reopen it to change its reconciliation")
		}
		if _, err := tx.Exec(ctx, `UPDATE reconciliation_matches SET unmatched_at = now(), unmatched_by = $2
			WHERE bank_transaction_id = $1 AND unmatched_at IS NULL`, id, p.UserID); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE bank_transactions SET status = 'unreconciled' WHERE id = $1`, id); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "bank.unmatch", "bank_transaction", id.String(), map[string]any{"journal_entry_ids": bt.MatchedEntryIDs}, nil); err != nil {
			return nil, err
		}
		return banking.LoadTransaction(ctx, tx, id, false)
	})
}

// ---- status ----------------------------------------------------------------------------------

type AccountStatus struct {
	BankAccountID         uuid.UUID `json:"bank_account_id" db:"bank_account_id"`
	BankAccountName       string    `json:"bank_account_name" db:"bank_account_name"`
	AsOf                  web.Date  `json:"as_of" db:"as_of"`
	StatementBalanceCents *int64    `json:"statement_balance_cents" db:"statement_balance_cents"`
	LedgerBalanceCents    int64     `json:"ledger_balance_cents" db:"ledger_balance_cents"`
	UnrecordedCount       int       `json:"unrecorded_count" db:"unrecorded_count"`
	UnrecordedCents       int64     `json:"unrecorded_cents" db:"unrecorded_cents"`
	UnpresentedCount      int       `json:"unpresented_count" db:"unpresented_count"`
	UnpresentedCents      int64     `json:"unpresented_cents" db:"unpresented_cents"`
	DifferenceCents       *int64    `json:"difference_cents" db:"-"`
	Lines90               int       `json:"lines_last_90_days" db:"lines_90"`
	Reconciled90          int       `json:"reconciled_last_90_days" db:"reconciled_90"`
	ReconciledPctBP       int64     `json:"reconciled_pct_bp" db:"-"`
	OldestUnreconciled    *web.Date `json:"oldest_unreconciled" db:"oldest_unreconciled"`
}

// status explains the gap between the bank statement and the ledger at the statement date:
// statement = ledger + unrecorded (on the statement, not in the ledger) - unpresented (in the
// ledger, not yet on the statement). Any remaining difference needs investigation.
func (h *Handler) status(w http.ResponseWriter, r *http.Request) {
	account, err := web.QUUID(r, "bank_account_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[AccountStatus], error) {
		today := web.Today()
		rows, err := database.Collect[AccountStatus](tx.Query(ctx, `
			WITH b AS (SELECT id, name, ledger_account_id, statement_balance_cents, coalesce(statement_balance_date, $2::date) AS as_of
			           FROM bank_accounts WHERE is_active AND ($1::uuid IS NULL OR id = $1))
			SELECT b.id AS bank_account_id, b.name AS bank_account_name, b.as_of, b.statement_balance_cents,
			  coalesce((SELECT sum(l.debit_cents - l.credit_cents) FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
			            WHERE l.account_id = b.ledger_account_id AND e.entry_date <= b.as_of), 0) AS ledger_balance_cents,
			  (SELECT count(*) FROM bank_transactions t WHERE t.bank_account_id = b.id AND t.status = 'unreconciled' AND t.txn_date <= b.as_of)::int AS unrecorded_count,
			  coalesce((SELECT sum(t.amount_cents) FROM bank_transactions t WHERE t.bank_account_id = b.id AND t.status = 'unreconciled' AND t.txn_date <= b.as_of), 0) AS unrecorded_cents,
			  (SELECT count(*) FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
			   WHERE l.account_id = b.ledger_account_id AND e.entry_date <= b.as_of AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL
			     AND e.source_type <> 'opening_balance'
			     AND NOT EXISTS (SELECT 1 FROM reconciliation_matches m JOIN bank_transactions t ON t.id = m.bank_transaction_id
			                     WHERE m.journal_line_id = l.id AND m.unmatched_at IS NULL AND t.txn_date <= b.as_of))::int AS unpresented_count,
			  coalesce((SELECT sum(l.debit_cents - l.credit_cents) FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
			   WHERE l.account_id = b.ledger_account_id AND e.entry_date <= b.as_of AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL
			     AND e.source_type <> 'opening_balance'
			     AND NOT EXISTS (SELECT 1 FROM reconciliation_matches m JOIN bank_transactions t ON t.id = m.bank_transaction_id
			                     WHERE m.journal_line_id = l.id AND m.unmatched_at IS NULL AND t.txn_date <= b.as_of)), 0) AS unpresented_cents,
			  (SELECT count(*) FROM bank_transactions t WHERE t.bank_account_id = b.id AND t.status <> 'excluded' AND t.txn_date > $2::date - 90)::int AS lines_90,
			  (SELECT count(*) FROM bank_transactions t WHERE t.bank_account_id = b.id AND t.status = 'reconciled' AND t.txn_date > $2::date - 90)::int AS reconciled_90,
			  (SELECT min(txn_date) FROM bank_transactions t WHERE t.bank_account_id = b.id AND t.status = 'unreconciled') AS oldest_unreconciled
			FROM b ORDER BY b.name`, account, today))
		if err != nil {
			return httpx.List[AccountStatus]{}, err
		}
		for i := range rows {
			s := &rows[i]
			if s.StatementBalanceCents != nil {
				d := *s.StatementBalanceCents - (s.LedgerBalanceCents + s.UnrecordedCents - s.UnpresentedCents)
				s.DifferenceCents = &d
			}
			if s.Lines90 > 0 {
				s.ReconciledPctBP = int64(s.Reconciled90) * 10000 / int64(s.Lines90)
			} else {
				s.ReconciledPctBP = 10000
			}
		}
		return httpx.List[AccountStatus]{Data: rows}, nil
	})
}
