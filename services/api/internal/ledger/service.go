// Package ledger is the general ledger: chart of accounts, tax rates, accounting periods and
// journal entries. Service.Post is the only code in the platform that writes journal lines.
// Every other module (invoicing, expenses, banking, procurement, costing) calls it inside its
// own transaction, so a document and its accounting are committed together or not at all.
package ledger

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/numbering"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Service struct{}

func NewService() *Service { return &Service{} }

type Account struct {
	ID               uuid.UUID `json:"id" db:"id"`
	Code             string    `json:"code" db:"code"`
	Name             string    `json:"name" db:"name"`
	Type             string    `json:"type" db:"type"`
	Subtype          string    `json:"subtype" db:"subtype"`
	SystemKey        *string   `json:"system_key" db:"system_key"`
	CostBehaviour    *string   `json:"cost_behaviour" db:"cost_behaviour"`
	CashFlowCategory *string   `json:"cash_flow_category" db:"cash_flow_category"`
	Description      *string   `json:"description" db:"description"`
	IsActive         bool      `json:"is_active" db:"is_active"`
	BalanceCents     int64     `json:"balance_cents" db:"balance_cents"`
}

type TaxRate struct {
	ID       uuid.UUID `json:"id" db:"id"`
	Code     string    `json:"code" db:"code"`
	Name     string    `json:"name" db:"name"`
	Kind     string    `json:"kind" db:"kind"`
	RateBP   int64     `json:"rate_bp" db:"rate_bp"`
	IsActive bool      `json:"is_active" db:"is_active"`
}

type Period struct {
	ID        uuid.UUID  `json:"id" db:"id"`
	StartDate web.Date   `json:"start_date" db:"start_date"`
	EndDate   web.Date   `json:"end_date" db:"end_date"`
	Status    string     `json:"status" db:"status"`
	ClosedAt  *time.Time `json:"closed_at" db:"closed_at"`
}

// LineInput is one side of a journal entry. Exactly one of Debit and Credit is positive.
type LineInput struct {
	AccountID    uuid.UUID  `json:"account_id"`
	Debit        int64      `json:"debit_cents"`
	Credit       int64      `json:"credit_cents"`
	Description  string     `json:"description,omitempty"`
	TaxRateID    *uuid.UUID `json:"tax_rate_id,omitempty"`
	CostCentreID *uuid.UUID `json:"cost_centre_id,omitempty"`
	ProjectID    *uuid.UUID `json:"project_id,omitempty"`
	JobID        *uuid.UUID `json:"job_id,omitempty"`
	CustomerID   *uuid.UUID `json:"customer_id,omitempty"`
	SupplierID   *uuid.UUID `json:"supplier_id,omitempty"`
}

type EntryInput struct {
	Date           time.Time
	Reference      string // optional; defaults to the entry number
	Description    string
	SourceType     string
	SourceID       *uuid.UUID
	IdempotencyKey string
	ReversesID     *uuid.UUID
	Lines          []LineInput
}

type Entry struct {
	ID                uuid.UUID  `json:"id" db:"id"`
	EntryNumber       int64      `json:"entry_number" db:"entry_number"`
	Reference         string     `json:"reference" db:"reference"`
	EntryDate         web.Date   `json:"entry_date" db:"entry_date"`
	Description       string     `json:"description" db:"description"`
	SourceType        string     `json:"source_type" db:"source_type"`
	SourceID          *uuid.UUID `json:"source_id" db:"source_id"`
	ReversesEntryID   *uuid.UUID `json:"reverses_entry_id" db:"reverses_entry_id"`
	ReversedByEntryID *uuid.UUID `json:"reversed_by_entry_id" db:"reversed_by_entry_id"`
	PostedBy          uuid.UUID  `json:"posted_by" db:"posted_by"`
	PostedByName      *string    `json:"posted_by_name" db:"posted_by_name"`
	PostedAt          time.Time  `json:"posted_at" db:"posted_at"`
	TotalCents        int64      `json:"total_cents" db:"total_cents"`
	Lines             []Line     `json:"lines,omitempty" db:"-"`
}

type Line struct {
	ID           uuid.UUID  `json:"id" db:"id"`
	LineNo       int        `json:"line_no" db:"line_no"`
	AccountID    uuid.UUID  `json:"account_id" db:"account_id"`
	AccountCode  string     `json:"account_code" db:"account_code"`
	AccountName  string     `json:"account_name" db:"account_name"`
	Debit        int64      `json:"debit_cents" db:"debit_cents"`
	Credit       int64      `json:"credit_cents" db:"credit_cents"`
	Description  *string    `json:"description" db:"description"`
	TaxRateID    *uuid.UUID `json:"tax_rate_id" db:"tax_rate_id"`
	CostCentreID *uuid.UUID `json:"cost_centre_id" db:"cost_centre_id"`
	ProjectID    *uuid.UUID `json:"project_id" db:"project_id"`
	JobID        *uuid.UUID `json:"job_id" db:"job_id"`
	CustomerID   *uuid.UUID `json:"customer_id" db:"customer_id"`
	SupplierID   *uuid.UUID `json:"supplier_id" db:"supplier_id"`
}

// Post validates and writes a balanced journal entry. The database re-checks balance, line
// count, immutability and closed periods, so a bug here cannot corrupt the ledger.
func (s *Service) Post(ctx context.Context, tx pgx.Tx, in EntryInput) (*Entry, error) {
	p := authz.From(ctx)
	if p == nil {
		return nil, httpx.Unauthorized
	}
	if in.IdempotencyKey != "" {
		var existing uuid.UUID
		err := tx.QueryRow(ctx, `SELECT id FROM journal_entries WHERE idempotency_key = $1`, in.IdempotencyKey).Scan(&existing)
		if err == nil {
			return s.Get(ctx, tx, existing)
		}
		if !database.NotFound(err) {
			return nil, err
		}
	}
	if in.Date.IsZero() {
		return nil, httpx.Invalid(map[string]string{"entry_date": "is required"})
	}
	if strings.TrimSpace(in.Description) == "" {
		return nil, httpx.Invalid(map[string]string{"description": "is required"})
	}
	lines := make([]LineInput, 0, len(in.Lines))
	for _, l := range in.Lines {
		if l.Debit == 0 && l.Credit == 0 {
			continue // zero lines (e.g. zero-rated VAT) carry no information
		}
		lines = append(lines, l)
	}
	if len(lines) < 2 {
		return nil, httpx.Unprocessable("unbalanced", "a journal entry needs at least two non-zero lines")
	}
	var dr, cr int64
	accountIDs := make([]uuid.UUID, 0, len(lines))
	for i, l := range lines {
		if l.Debit < 0 || l.Credit < 0 || (l.Debit > 0 && l.Credit > 0) {
			return nil, httpx.Invalid(map[string]string{fmt.Sprintf("lines[%d]", i): "must have either a debit or a credit, not both, and no negatives"})
		}
		dr += l.Debit
		cr += l.Credit
		accountIDs = append(accountIDs, l.AccountID)
	}
	if dr != cr {
		return nil, httpx.Unprocessable("unbalanced", "debits (%d) and credits (%d) must be equal", dr, cr)
	}
	var inactive []string
	rows, err := tx.Query(ctx, `SELECT code || ' ' || name FROM accounts WHERE id = ANY($1) AND NOT is_active`, accountIDs)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var n string
		if err := rows.Scan(&n); err != nil {
			return nil, err
		}
		inactive = append(inactive, n)
	}
	rows.Close()
	if len(inactive) > 0 {
		return nil, httpx.Unprocessable("inactive_account", "cannot post to archived account(s): %s", strings.Join(inactive, ", "))
	}
	var found int
	if err := tx.QueryRow(ctx, `SELECT count(DISTINCT id) FROM accounts WHERE id = ANY($1)`, accountIDs).Scan(&found); err != nil {
		return nil, err
	}
	if found != countDistinct(accountIDs) {
		return nil, httpx.Unprocessable("invalid_account", "one or more accounts do not exist in this business")
	}
	if err := s.ensurePeriodOpen(ctx, tx, in.Date); err != nil {
		return nil, err
	}

	_, number, err := numbering.Next(ctx, tx, p.BusinessID, "JE")
	if err != nil {
		return nil, err
	}
	ref := strings.TrimSpace(in.Reference)
	if ref == "" {
		ref = fmt.Sprintf("JE-%06d", number)
	}
	var idem *string
	if in.IdempotencyKey != "" {
		idem = &in.IdempotencyKey
	}
	var id uuid.UUID
	err = tx.QueryRow(ctx, `
		INSERT INTO journal_entries (business_id, entry_number, reference, entry_date, description, source_type, source_id,
		                             reverses_entry_id, idempotency_key, posted_by)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
		p.BusinessID, number, ref, in.Date, strings.TrimSpace(in.Description), in.SourceType, in.SourceID,
		in.ReversesID, idem, p.UserID).Scan(&id)
	if err != nil {
		if database.IsUnique(err, "journal_entries_business_id_reference_key") {
			return nil, httpx.Conflict("duplicate_reference", "journal reference %q is already used", ref)
		}
		return nil, err
	}
	batch := &pgx.Batch{}
	for i, l := range lines {
		var desc *string
		if d := strings.TrimSpace(l.Description); d != "" {
			desc = &d
		}
		batch.Queue(`
			INSERT INTO journal_lines (business_id, journal_entry_id, line_no, account_id, debit_cents, credit_cents, description,
			                           tax_rate_id, cost_centre_id, project_id, job_id, customer_id, supplier_id)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
			p.BusinessID, id, i+1, l.AccountID, l.Debit, l.Credit, desc, l.TaxRateID, l.CostCentreID, l.ProjectID, l.JobID, l.CustomerID, l.SupplierID)
	}
	if err := tx.SendBatch(ctx, batch).Close(); err != nil {
		return nil, err
	}
	// Check the deferred constraints now so the caller gets the error, not COMMIT.
	if _, err := tx.Exec(ctx, `SET CONSTRAINTS journal_lines_balance, journal_entries_have_lines IMMEDIATE`); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `SET CONSTRAINTS journal_lines_balance, journal_entries_have_lines DEFERRED`); err != nil {
		return nil, err
	}
	return s.Get(ctx, tx, id)
}

func countDistinct(ids []uuid.UUID) int {
	m := map[uuid.UUID]struct{}{}
	for _, id := range ids {
		m[id] = struct{}{}
	}
	return len(m)
}

// ensurePeriodOpen creates the month's period if it does not exist yet and rejects closed ones
// with a readable error (the trigger would reject them too).
func (s *Service) ensurePeriodOpen(ctx context.Context, tx pgx.Tx, d time.Time) error {
	start := time.Date(d.Year(), d.Month(), 1, 0, 0, 0, 0, time.UTC)
	end := start.AddDate(0, 1, -1)
	var status string
	err := tx.QueryRow(ctx, `
		INSERT INTO accounting_periods (business_id, start_date, end_date) VALUES (app_business_id(), $1, $2)
		ON CONFLICT (business_id, start_date) DO UPDATE SET start_date = EXCLUDED.start_date
		RETURNING status`, start, end).Scan(&status)
	if err != nil {
		return err
	}
	if status == "closed" {
		return httpx.Unprocessable("period_closed", "the %s period is closed; reopen it or post into an open period", start.Format("January 2006"))
	}
	return nil
}

// Reverse posts the mirror image of an entry, dated date, and links the two. The original is
// never changed beyond that link.
func (s *Service) Reverse(ctx context.Context, tx pgx.Tx, entryID uuid.UUID, date time.Time, reason, sourceType string) (*Entry, error) {
	orig, err := s.Get(ctx, tx, entryID)
	if err != nil {
		return nil, err
	}
	if orig.ReversedByEntryID != nil {
		return nil, httpx.Conflict("already_reversed", "entry %s has already been reversed", orig.Reference)
	}
	if orig.ReversesEntryID != nil {
		return nil, httpx.Conflict("is_reversal", "entry %s is itself a reversal; post a new entry instead", orig.Reference)
	}
	if date.IsZero() {
		date = orig.EntryDate.Time
	}
	if date.Before(orig.EntryDate.Time) {
		return nil, httpx.Unprocessable("invalid_date", "a reversal cannot be dated before the entry it reverses")
	}
	if sourceType == "" {
		sourceType = "reversal"
	}
	lines := make([]LineInput, len(orig.Lines))
	for i, l := range orig.Lines {
		desc := ""
		if l.Description != nil {
			desc = *l.Description
		}
		lines[i] = LineInput{AccountID: l.AccountID, Debit: l.Credit, Credit: l.Debit, Description: desc,
			TaxRateID: l.TaxRateID, CostCentreID: l.CostCentreID, ProjectID: l.ProjectID, JobID: l.JobID,
			CustomerID: l.CustomerID, SupplierID: l.SupplierID}
	}
	desc := "Reversal of " + orig.Reference
	if strings.TrimSpace(reason) != "" {
		desc += ": " + strings.TrimSpace(reason)
	}
	rev, err := s.Post(ctx, tx, EntryInput{
		Date: date, Reference: orig.Reference + "-REV", Description: desc, SourceType: sourceType,
		SourceID: orig.SourceID, ReversesID: &orig.ID, Lines: lines,
	})
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `UPDATE journal_entries SET reversed_by_entry_id = $2 WHERE id = $1`, orig.ID, rev.ID); err != nil {
		return nil, err
	}
	if err := audit.Record(ctx, tx, "journal.reverse", "journal_entry", orig.ID.String(), nil, map[string]any{"reversal_id": rev.ID, "reason": reason}); err != nil {
		return nil, err
	}
	return rev, nil
}

const entrySelect = `
	SELECT e.id, e.entry_number, e.reference, e.entry_date, e.description, e.source_type, e.source_id,
	       e.reverses_entry_id, e.reversed_by_entry_id, e.posted_by, u.full_name AS posted_by_name, e.posted_at,
	       (SELECT coalesce(sum(debit_cents),0) FROM journal_lines l WHERE l.journal_entry_id = e.id) AS total_cents
	FROM journal_entries e LEFT JOIN users u ON u.id = e.posted_by`

func (s *Service) Get(ctx context.Context, tx pgx.Tx, id uuid.UUID) (*Entry, error) {
	e, err := database.One[Entry](tx.Query(ctx, entrySelect+` WHERE e.id = $1`, id))
	if err != nil {
		if database.NotFound(err) {
			return nil, httpx.NotFound("journal entry")
		}
		return nil, err
	}
	e.Lines, err = database.Collect[Line](tx.Query(ctx, `
		SELECT l.id, l.line_no, l.account_id, a.code AS account_code, a.name AS account_name, l.debit_cents, l.credit_cents,
		       l.description, l.tax_rate_id, l.cost_centre_id, l.project_id, l.job_id, l.customer_id, l.supplier_id
		FROM journal_lines l JOIN accounts a ON a.id = l.account_id
		WHERE l.journal_entry_id = $1 ORDER BY l.line_no`, id))
	if err != nil {
		return nil, err
	}
	return &e, nil
}

// SystemAccount returns the id of the account holding a system key.
func (s *Service) SystemAccount(ctx context.Context, tx pgx.Tx, key string) (uuid.UUID, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `SELECT id FROM accounts WHERE system_key = $1`, key).Scan(&id)
	if database.NotFound(err) {
		return uuid.Nil, httpx.Unprocessable("missing_system_account", "the %s account is missing from the chart of accounts", strings.ReplaceAll(key, "_", " "))
	}
	return id, err
}

// AccountInfo is the minimum other modules need to validate an account choice.
type AccountInfo struct {
	ID       uuid.UUID `db:"id"`
	Code     string    `db:"code"`
	Name     string    `db:"name"`
	Type     string    `db:"type"`
	Subtype  string    `db:"subtype"`
	IsActive bool      `db:"is_active"`
}

func (s *Service) AccountInfo(ctx context.Context, tx pgx.Tx, id uuid.UUID) (AccountInfo, error) {
	a, err := database.One[AccountInfo](tx.Query(ctx, `SELECT id, code, name, type, subtype, is_active FROM accounts WHERE id = $1`, id))
	if database.NotFound(err) {
		return a, httpx.Unprocessable("invalid_account", "account not found in this business")
	}
	return a, err
}

func (s *Service) TaxRate(ctx context.Context, tx pgx.Tx, id uuid.UUID) (TaxRate, error) {
	t, err := database.One[TaxRate](tx.Query(ctx, `SELECT id, code, name, kind, rate_bp, is_active FROM tax_rates WHERE id = $1`, id))
	if database.NotFound(err) {
		return t, httpx.Unprocessable("invalid_tax_rate", "tax rate not found in this business")
	}
	return t, err
}

// TaxRateFor validates a tax rate for a business: a business that is not VAT registered may
// only use rates that carry no VAT.
func (s *Service) TaxRateFor(ctx context.Context, tx pgx.Tx, id uuid.UUID) (TaxRate, error) {
	t, err := s.TaxRate(ctx, tx, id)
	if err != nil {
		return t, err
	}
	if !t.IsActive {
		return t, httpx.Unprocessable("inactive_tax_rate", "tax rate %s is archived", t.Code)
	}
	if t.RateBP > 0 {
		var registered bool
		if err := tx.QueryRow(ctx, `SELECT vat_registered FROM businesses WHERE id = app_business_id()`).Scan(&registered); err != nil {
			return t, err
		}
		if !registered {
			return t, httpx.Unprocessable("not_vat_registered", "this business is not VAT registered, so it cannot charge or claim VAT; use the No VAT rate")
		}
	}
	return t, nil
}

// Balance returns the signed (debit minus credit) balance of an account up to and including asOf.
func (s *Service) Balance(ctx context.Context, q database.Querier, accountID uuid.UUID, asOf time.Time) (int64, error) {
	var b int64
	err := q.QueryRow(ctx, `
		SELECT coalesce(sum(l.debit_cents - l.credit_cents), 0)
		FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
		WHERE l.account_id = $1 AND e.entry_date <= $2`, accountID, asOf).Scan(&b)
	return b, err
}
