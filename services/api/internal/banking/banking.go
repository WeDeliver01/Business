// Package banking owns bank accounts, statement imports and the imported statement lines.
// Each bank account has its own ledger account; statement lines never post to the ledger by
// themselves. Reconciliation links them to ledger lines.
package banking

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/documents"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct {
	db       *database.DB
	ledger   *ledger.Service
	docs     *documents.Service
	maxBytes int64
}

func NewHandler(db *database.DB, l *ledger.Service, docs *documents.Service, maxBytes int64) *Handler {
	return &Handler{db: db, ledger: l, docs: docs, maxBytes: maxBytes}
}

func (h *Handler) Routes(r chi.Router) {
	view, manage := authz.Require(authz.BankingView), authz.Require(authz.BankingManage)
	r.With(view).Get("/bank-accounts", h.listAccounts)
	r.With(manage).Post("/bank-accounts", h.createAccount)
	r.With(manage).Patch("/bank-accounts/{id}", h.updateAccount)
	r.With(view).Get("/bank-imports", h.listImports)
	r.With(manage).Post("/bank-imports", h.importCSV)
	r.With(view).Get("/bank-transactions", h.listTransactions)
	r.With(authz.Require(authz.ReconciliationManage)).Post("/bank-transactions/{id}/exclude", h.exclude)
	r.With(authz.Require(authz.ReconciliationManage)).Post("/bank-transactions/{id}/include", h.include)
}

type Account struct {
	ID                    uuid.UUID  `json:"id" db:"id"`
	Name                  string     `json:"name" db:"name"`
	BankName              *string    `json:"bank_name" db:"bank_name"`
	AccountNumberLast4    *string    `json:"account_number_last4" db:"account_number_last4"`
	AccountType           string     `json:"account_type" db:"account_type"`
	Currency              string     `json:"currency" db:"currency"`
	LedgerAccountID       uuid.UUID  `json:"ledger_account_id" db:"ledger_account_id"`
	LedgerAccountCode     string     `json:"ledger_account_code" db:"ledger_account_code"`
	LedgerBalanceCents    int64      `json:"ledger_balance_cents" db:"ledger_balance_cents"`
	StatementBalanceCents *int64     `json:"statement_balance_cents" db:"statement_balance_cents"`
	StatementBalanceDate  *web.Date  `json:"statement_balance_date" db:"statement_balance_date"`
	UnreconciledCount     int        `json:"unreconciled_count" db:"unreconciled_count"`
	UnreconciledCents     int64      `json:"unreconciled_cents" db:"unreconciled_cents"`
	LastImportAt          *time.Time `json:"last_import_at" db:"last_import_at"`
	IsActive              bool       `json:"is_active" db:"is_active"`
}

const accountSelect = `
	SELECT b.id, b.name, b.bank_name, b.account_number_last4, b.account_type, b.currency, b.ledger_account_id, a.code AS ledger_account_code,
	       coalesce((SELECT sum(l.debit_cents - l.credit_cents) FROM journal_lines l WHERE l.account_id = b.ledger_account_id), 0) AS ledger_balance_cents,
	       b.statement_balance_cents, b.statement_balance_date,
	       (SELECT count(*) FROM bank_transactions t WHERE t.bank_account_id = b.id AND t.status = 'unreconciled')::int AS unreconciled_count,
	       coalesce((SELECT sum(t.amount_cents) FROM bank_transactions t WHERE t.bank_account_id = b.id AND t.status = 'unreconciled'), 0) AS unreconciled_cents,
	       (SELECT max(created_at) FROM bank_imports i WHERE i.bank_account_id = b.id) AS last_import_at, b.is_active
	FROM bank_accounts b JOIN accounts a ON a.id = b.ledger_account_id`

func (h *Handler) listAccounts(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Account], error) {
		rows, err := database.Collect[Account](tx.Query(ctx, accountSelect+` ORDER BY b.is_active DESC, b.name`))
		return httpx.List[Account]{Data: rows}, err
	})
}

type AccountInput struct {
	Name                string   `json:"name"`
	BankName            *string  `json:"bank_name"`
	AccountNumberLast4  *string  `json:"account_number_last4"`
	AccountType         string   `json:"account_type"`
	OpeningBalanceCents int64    `json:"opening_balance_cents"`
	OpeningBalanceDate  web.Date `json:"opening_balance_date"`
}

func (in *AccountInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("name", in.Name)
	if in.AccountType == "" {
		in.AccountType = "current"
	}
	v.OneOf("account_type", in.AccountType, "current", "savings", "credit_card", "cash", "investment")
	if in.AccountNumberLast4 != nil && *in.AccountNumberLast4 != "" {
		s := *in.AccountNumberLast4
		if len(s) > 4 {
			s = s[len(s)-4:]
			in.AccountNumberLast4 = &s
		}
		for _, c := range s {
			if c < '0' || c > '9' {
				v.Add("account_number_last4", "store only the last four digits")
			}
		}
	}
	if in.OpeningBalanceCents != 0 && in.OpeningBalanceDate.IsZero() {
		v.Add("opening_balance_date", "is required with an opening balance")
	}
	return v.Result()
}

// createAccount adds a bank account with its own ledger account (10xx for bank, savings and cash,
// 13xx for investments, 24xx for credit cards) and posts its opening balance against opening
// balance equity.
func (h *Handler) createAccount(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in AccountInput) (*Account, error) {
		base, typ, subtype, flow := 1000, "asset", "bank", ""
		switch in.AccountType {
		case "credit_card":
			base, typ, subtype = 2410, "liability", "current_liability"
		case "investment":
			// Investments are assets but not cash: they stay out of cash in bank, runway and the
			// cash flow statement's cash line until the money is moved back to a bank account.
			// Money moved into one shows as an investing outflow in the cash flow statement.
			base, typ, subtype, flow = 1300, "asset", "current_asset", "investing"
		}
		var code int
		if err := tx.QueryRow(ctx, `SELECT coalesce(max(code::int), $1 - 1) + 1 FROM accounts WHERE code ~ '^[0-9]+$' AND code::int BETWEEN $1 AND $1 + 49`, base).Scan(&code); err != nil {
			return nil, err
		}
		var ledgerID uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO accounts (business_id, code, name, type, subtype, cash_flow_category) VALUES ($1,$2,$3,$4,$5,nullif($6,'')) RETURNING id`,
			p.BusinessID, fmt.Sprint(code), strings.TrimSpace(in.Name), typ, subtype, flow).Scan(&ledgerID); err != nil {
			return nil, err
		}
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO bank_accounts (business_id, name, bank_name, account_number_last4, account_type, ledger_account_id)
			VALUES ($1,$2,$3,nullif($4,''),$5,$6) RETURNING id`, p.BusinessID, strings.TrimSpace(in.Name), in.BankName,
			deref(in.AccountNumberLast4), in.AccountType, ledgerID).Scan(&id); err != nil {
			return nil, err
		}
		if in.OpeningBalanceCents != 0 {
			obe, err := h.ledger.SystemAccount(ctx, tx, ledger.KeyOpeningBalance)
			if err != nil {
				return nil, err
			}
			amt := in.OpeningBalanceCents
			lines := []ledger.LineInput{{AccountID: ledgerID, Debit: amt, Description: "Opening balance"}, {AccountID: obe, Credit: amt, Description: "Opening balance"}}
			if amt < 0 {
				lines = []ledger.LineInput{{AccountID: ledgerID, Credit: -amt, Description: "Opening balance"}, {AccountID: obe, Debit: -amt, Description: "Opening balance"}}
			}
			if _, err := h.ledger.Post(ctx, tx, ledger.EntryInput{Date: in.OpeningBalanceDate.Time, Description: "Opening balance: " + in.Name,
				SourceType: "opening_balance", Lines: lines}); err != nil {
				return nil, err
			}
			if _, err := tx.Exec(ctx, `UPDATE bank_accounts SET statement_balance_cents = $2, statement_balance_date = $3 WHERE id = $1`, id, amt, in.OpeningBalanceDate); err != nil {
				return nil, err
			}
		}
		a, err := database.One[Account](tx.Query(ctx, accountSelect+` WHERE b.id = $1`, id))
		if err != nil {
			return nil, err
		}
		return &a, audit.Record(ctx, tx, "bank_account.create", "bank_account", id.String(), nil, a)
	})
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func (h *Handler) updateAccount(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in struct {
		Name     *string `json:"name"`
		BankName *string `json:"bank_name"`
		IsActive *bool   `json:"is_active"`
	}) (*Account, error) {
		tag, err := tx.Exec(ctx, `UPDATE bank_accounts SET name = coalesce($2, name), bank_name = coalesce($3, bank_name), is_active = coalesce($4, is_active) WHERE id = $1`,
			id, in.Name, in.BankName, in.IsActive)
		if err == nil && tag.RowsAffected() == 0 {
			return nil, httpx.NotFound("bank account")
		}
		if err != nil {
			return nil, err
		}
		a, err := database.One[Account](tx.Query(ctx, accountSelect+` WHERE b.id = $1`, id))
		if err != nil {
			return nil, err
		}
		return &a, audit.Record(ctx, tx, "bank_account.update", "bank_account", id.String(), nil, in)
	})
}

// ---- imports ---------------------------------------------------------------------------------

type Import struct {
	ID              uuid.UUID  `json:"id" db:"id"`
	BankAccountID   uuid.UUID  `json:"bank_account_id" db:"bank_account_id"`
	BankAccountName string     `json:"bank_account_name" db:"bank_account_name"`
	Filename        string     `json:"filename" db:"filename"`
	FileSHA256      string     `json:"file_sha256" db:"file_sha256"`
	DocumentID      *uuid.UUID `json:"document_id" db:"document_id"`
	RowsTotal       int        `json:"rows_total" db:"rows_total"`
	RowsImported    int        `json:"rows_imported" db:"rows_imported"`
	RowsDuplicate   int        `json:"rows_duplicate" db:"rows_duplicate"`
	RowsFailed      int        `json:"rows_failed" db:"rows_failed"`
	Errors          []RowError `json:"errors" db:"errors"`
	ImportedBy      string     `json:"imported_by" db:"imported_by"`
	CreatedAt       time.Time  `json:"created_at" db:"created_at"`
	FirstDate       *web.Date  `json:"first_date" db:"first_date"`
	LastDate        *web.Date  `json:"last_date" db:"last_date"`
}

const importSelect = `
	SELECT i.id, i.bank_account_id, b.name AS bank_account_name, i.filename, i.file_sha256, i.document_id, i.rows_total, i.rows_imported,
	       i.rows_duplicate, i.rows_failed, i.errors, u.full_name AS imported_by, i.created_at,
	       (SELECT min(txn_date) FROM bank_transactions t WHERE t.bank_import_id = i.id) AS first_date,
	       (SELECT max(txn_date) FROM bank_transactions t WHERE t.bank_import_id = i.id) AS last_date
	FROM bank_imports i JOIN bank_accounts b ON b.id = i.bank_account_id JOIN users u ON u.id = i.imported_by`

func (h *Handler) listImports(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Import], error) {
		rows, err := database.Collect[Import](tx.Query(ctx, importSelect+` ORDER BY i.created_at DESC LIMIT 200`))
		return httpx.List[Import]{Data: rows}, err
	})
}

// importCSV takes multipart/form-data: file, bank_account_id and optional column overrides
// (date_column, description_column, amount_column, debit_column, credit_column,
// reference_column, balance_column, date_format). Rows already imported are counted as
// duplicates and skipped; the import, its file and its results are all kept.
func (h *Handler) importCSV(w http.ResponseWriter, r *http.Request) {
	name, data, err := documents.ReadUpload(r, "file", h.maxBytes)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	bankID, err := uuid.Parse(r.FormValue("bank_account_id"))
	if err != nil {
		httpx.Fail(w, r, httpx.Invalid(map[string]string{"bank_account_id": "is required"}))
		return
	}
	rows, rowErrs, err := Parse(data, Mapping{
		Date: r.FormValue("date_column"), Description: r.FormValue("description_column"), Amount: r.FormValue("amount_column"),
		Debit: r.FormValue("debit_column"), Credit: r.FormValue("credit_column"), Reference: r.FormValue("reference_column"),
		Balance: r.FormValue("balance_column"), DateFormat: r.FormValue("date_format"),
	})
	if err != nil {
		httpx.Fail(w, r, httpx.Unprocessable("unreadable_statement", "%s", err.Error()))
		return
	}
	if rowErrs == nil {
		rowErrs = []RowError{}
	}
	if !strings.HasSuffix(strings.ToLower(name), ".csv") && !strings.HasSuffix(strings.ToLower(name), ".txt") {
		name += ".csv"
	}
	sum := sha256.Sum256(data)
	web.Tx(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Import, error) {
		var active bool
		if err := tx.QueryRow(ctx, `SELECT is_active FROM bank_accounts WHERE id = $1 FOR UPDATE`, bankID).Scan(&active); err != nil {
			if database.NotFound(err) {
				return nil, httpx.Invalid(map[string]string{"bank_account_id": "bank account not found"})
			}
			return nil, err
		}
		doc, err := h.docs.Store(ctx, tx, p, documents.StoreInput{Filename: name, Data: data, Category: "bank_statement"})
		if err != nil {
			return nil, err
		}
		importID := uuid.New()
		if _, err := tx.Exec(ctx, `INSERT INTO bank_imports (id, business_id, bank_account_id, filename, file_sha256, document_id, rows_total,
			rows_imported, rows_duplicate, rows_failed, errors, imported_by) VALUES ($1,$2,$3,$4,$5,$6,$7,0,0,$8,$9,$10)`,
			importID, p.BusinessID, bankID, name, hex.EncodeToString(sum[:]), doc.ID, len(rows)+len(rowErrs), len(rowErrs), rowErrs, p.UserID); err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE documents SET linked_type = 'bank_import', linked_id = $2 WHERE id = $1`, doc.ID, importID); err != nil {
			return nil, err
		}
		imported, dup := 0, 0
		var latest *Row
		for i := range rows {
			row := rows[i]
			tag, err := tx.Exec(ctx, `INSERT INTO bank_transactions (business_id, bank_account_id, bank_import_id, txn_date, description, reference,
				amount_cents, balance_cents, fingerprint) VALUES ($1,$2,$3,$4,$5,nullif($6,''),$7,$8,$9)
				ON CONFLICT (business_id, bank_account_id, fingerprint) DO NOTHING`,
				p.BusinessID, bankID, importID, row.Date, row.Description, row.Reference, row.Amount, row.Balance, row.Fingerprint)
			if err != nil {
				return nil, err
			}
			if tag.RowsAffected() == 0 {
				dup++
			} else {
				imported++
			}
			if row.Balance != nil && (latest == nil || !row.Date.Before(latest.Date)) {
				latest = &rows[i]
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE bank_imports SET rows_imported = $2, rows_duplicate = $3 WHERE id = $1`, importID, imported, dup); err != nil {
			return nil, err
		}
		if latest != nil {
			if _, err := tx.Exec(ctx, `UPDATE bank_accounts SET statement_balance_cents = $2, statement_balance_date = $3
				WHERE id = $1 AND (statement_balance_date IS NULL OR statement_balance_date <= $3)`, bankID, *latest.Balance, latest.Date); err != nil {
				return nil, err
			}
		}
		if err := audit.Record(ctx, tx, "bank.import", "bank_import", importID.String(), nil,
			map[string]any{"filename": name, "imported": imported, "duplicates": dup, "failed": len(rowErrs)}); err != nil {
			return nil, err
		}
		imp, err := database.One[Import](tx.Query(ctx, importSelect+` WHERE i.id = $1`, importID))
		return &imp, err
	})
}

// ---- statement lines -------------------------------------------------------------------------

type Transaction struct {
	ID              uuid.UUID  `json:"id" db:"id"`
	BankAccountID   uuid.UUID  `json:"bank_account_id" db:"bank_account_id"`
	BankAccountName string     `json:"bank_account_name" db:"bank_account_name"`
	TxnDate         web.Date   `json:"txn_date" db:"txn_date"`
	Description     string     `json:"description" db:"description"`
	Reference       *string    `json:"reference" db:"reference"`
	AmountCents     int64      `json:"amount_cents" db:"amount_cents"`
	BalanceCents    *int64     `json:"balance_cents" db:"balance_cents"`
	Status          string     `json:"status" db:"status"`
	ExcludedReason  *string    `json:"excluded_reason" db:"excluded_reason"`
	MatchedEntries  []string   `json:"matched_references" db:"matched_references"`
	MatchedEntryIDs []string   `json:"matched_entry_ids" db:"matched_entry_ids"`
	ImportID        *uuid.UUID `json:"bank_import_id" db:"bank_import_id"`
}

const txnSelect = `
	SELECT t.id, t.bank_account_id, b.name AS bank_account_name, t.txn_date, t.description, t.reference, t.amount_cents, t.balance_cents,
	       t.status, t.excluded_reason, t.bank_import_id,
	       coalesce((SELECT array_agg(DISTINCT e.reference) FROM reconciliation_matches m JOIN journal_lines l ON l.id = m.journal_line_id
	                 JOIN journal_entries e ON e.id = l.journal_entry_id WHERE m.bank_transaction_id = t.id AND m.unmatched_at IS NULL), '{}') AS matched_references,
	       coalesce((SELECT array_agg(DISTINCT e.id::text) FROM reconciliation_matches m JOIN journal_lines l ON l.id = m.journal_line_id
	                 JOIN journal_entries e ON e.id = l.journal_entry_id WHERE m.bank_transaction_id = t.id AND m.unmatched_at IS NULL), '{}') AS matched_entry_ids
	FROM bank_transactions t JOIN bank_accounts b ON b.id = t.bank_account_id`

func (h *Handler) listTransactions(w http.ResponseWriter, r *http.Request) {
	account, err := web.QUUID(r, "bank_account_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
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
	limit, err := web.QInt(r, "limit", 500, 1, 2000)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	status, q := web.QString(r, "status"), web.QString(r, "q")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Transaction], error) {
		rows, err := database.Collect[Transaction](tx.Query(ctx, txnSelect+`
			WHERE ($1::uuid IS NULL OR t.bank_account_id = $1) AND ($2 = '' OR t.status = $2) AND t.txn_date BETWEEN $3 AND $4
			  AND ($5 = '' OR t.description ILIKE '%' || $5 || '%' OR t.reference ILIKE '%' || $5 || '%')
			ORDER BY t.txn_date DESC, t.created_at DESC LIMIT $6`, account, status, from, to, q, limit))
		return httpx.List[Transaction]{Data: rows}, err
	})
}

// LoadTransaction is used by reconciliation.
func LoadTransaction(ctx context.Context, tx pgx.Tx, id uuid.UUID, lock bool) (*Transaction, error) {
	q := txnSelect + ` WHERE t.id = $1`
	if lock {
		q += ` FOR UPDATE OF t`
	}
	t, err := database.One[Transaction](tx.Query(ctx, q, id))
	if database.NotFound(err) {
		return nil, httpx.NotFound("bank transaction")
	}
	return &t, err
}

func (h *Handler) exclude(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in struct {
		Reason string `json:"reason"`
	}) (*Transaction, error) {
		if strings.TrimSpace(in.Reason) == "" {
			return nil, httpx.Invalid(map[string]string{"reason": "say why this line is excluded (for example: duplicate on statement)"})
		}
		t, err := LoadTransaction(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if t.Status != "unreconciled" {
			return nil, httpx.Conflict("not_unreconciled", "only unreconciled lines can be excluded")
		}
		if _, err := tx.Exec(ctx, `UPDATE bank_transactions SET status = 'excluded', excluded_reason = $2 WHERE id = $1`, id, in.Reason); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "bank.exclude", "bank_transaction", id.String(), nil, in); err != nil {
			return nil, err
		}
		return LoadTransaction(ctx, tx, id, false)
	})
}

func (h *Handler) include(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Transaction, error) {
		tag, err := tx.Exec(ctx, `UPDATE bank_transactions SET status = 'unreconciled', excluded_reason = NULL WHERE id = $1 AND status = 'excluded'`, id)
		if err == nil && tag.RowsAffected() == 0 {
			return nil, httpx.Conflict("not_excluded", "this line is not excluded")
		}
		if err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "bank.include", "bank_transaction", id.String(), nil, nil); err != nil {
			return nil, err
		}
		return LoadTransaction(ctx, tx, id, false)
	})
}
