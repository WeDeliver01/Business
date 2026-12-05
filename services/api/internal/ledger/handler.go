package ledger

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct {
	db  *database.DB
	svc *Service
}

func NewHandler(db *database.DB, svc *Service) *Handler { return &Handler{db: db, svc: svc} }

func (h *Handler) Routes(r chi.Router) {
	r.With(authz.Require(authz.LedgerView)).Get("/accounts", h.listAccounts)
	r.With(authz.Require(authz.AccountsManage)).Post("/accounts", h.createAccount)
	r.With(authz.Require(authz.AccountsManage)).Patch("/accounts/{accountID}", h.updateAccount)
	r.With(authz.Require(authz.LedgerView)).Get("/tax-rates", h.listTaxRates)
	r.With(authz.Require(authz.AccountsManage)).Post("/tax-rates", h.createTaxRate)
	r.With(authz.Require(authz.LedgerView)).Get("/accounting-periods", h.listPeriods)
	r.With(authz.Require(authz.PeriodsClose)).Post("/accounting-periods/close", h.closePeriod)
	r.With(authz.Require(authz.PeriodsClose)).Post("/accounting-periods/{periodID}/reopen", h.reopenPeriod)
	r.With(authz.Require(authz.LedgerView)).Get("/journal-entries", h.listEntries)
	r.With(authz.Require(authz.JournalsPost)).Post("/journal-entries", h.postEntry)
	r.With(authz.Require(authz.LedgerView)).Get("/journal-entries/{entryID}", h.getEntry)
	r.With(authz.Require(authz.JournalsReverse)).Post("/journal-entries/{entryID}/reverse", h.reverseEntry)
	r.With(authz.Require(authz.AccountsManage)).Post("/opening-balances", h.openingBalances)
	r.With(authz.Require(authz.LedgerView)).Get("/ledger", h.ledgerLines)
}

// ---- accounts --------------------------------------------------------------------------------

func (h *Handler) listAccounts(w http.ResponseWriter, r *http.Request) {
	asOf, err := web.QDate(r, "as_of", web.Today())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	includeArchived := web.QString(r, "include_archived") == "true"
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Account], error) {
		rows, err := database.Collect[Account](tx.Query(ctx, `
			SELECT a.id, a.code, a.name, a.type, a.subtype, a.system_key, a.cost_behaviour, a.cash_flow_category,
			       a.description, a.is_active,
			       coalesce((SELECT sum(l.debit_cents - l.credit_cents) FROM journal_lines l
			                 JOIN journal_entries e ON e.id = l.journal_entry_id
			                 WHERE l.account_id = a.id AND e.entry_date <= $1), 0) AS balance_cents
			FROM accounts a WHERE ($2 OR a.is_active) ORDER BY a.code`, asOf, includeArchived))
		return httpx.List[Account]{Data: rows}, err
	})
}

type AccountInput struct {
	Code             string  `json:"code"`
	Name             string  `json:"name"`
	Subtype          string  `json:"subtype"`
	CostBehaviour    *string `json:"cost_behaviour"`
	CashFlowCategory *string `json:"cash_flow_category"`
	Description      *string `json:"description"`
}

func (in AccountInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("code", in.Code)
	v.MaxLen("code", in.Code, 20)
	v.Required("name", in.Name)
	v.MaxLen("name", in.Name, 120)
	if _, ok := SubtypeType[in.Subtype]; !ok {
		v.Add("subtype", "is not a recognised account subtype")
	}
	if in.CostBehaviour != nil && *in.CostBehaviour != "" {
		v.OneOf("cost_behaviour", *in.CostBehaviour, "variable", "fixed")
	}
	if in.CashFlowCategory != nil && *in.CashFlowCategory != "" {
		v.OneOf("cash_flow_category", *in.CashFlowCategory, "operating", "investing", "financing")
	}
	return v.Result()
}

func emptyNil(s *string) *string {
	if s == nil || strings.TrimSpace(*s) == "" {
		return nil
	}
	t := strings.TrimSpace(*s)
	return &t
}

func (h *Handler) createAccount(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in AccountInput) (Account, error) {
		a, err := database.One[Account](tx.Query(ctx, `
			INSERT INTO accounts (business_id, code, name, type, subtype, cost_behaviour, cash_flow_category, description)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
			RETURNING id, code, name, type, subtype, system_key, cost_behaviour, cash_flow_category, description, is_active, 0::bigint AS balance_cents`,
			p.BusinessID, strings.TrimSpace(in.Code), strings.TrimSpace(in.Name), SubtypeType[in.Subtype], in.Subtype,
			emptyNil(in.CostBehaviour), emptyNil(in.CashFlowCategory), emptyNil(in.Description)))
		if database.IsUnique(err, "") {
			return a, httpx.Conflict("duplicate_code", "account code %s is already used", in.Code)
		}
		if err != nil {
			return a, err
		}
		return a, audit.Record(ctx, tx, "account.create", "account", a.ID.String(), nil, a)
	})
}

type AccountUpdate struct {
	Name             *string `json:"name"`
	Code             *string `json:"code"`
	CostBehaviour    *string `json:"cost_behaviour"`
	CashFlowCategory *string `json:"cash_flow_category"`
	Description      *string `json:"description"`
	IsActive         *bool   `json:"is_active"`
}

func (h *Handler) updateAccount(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "accountID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in AccountUpdate) (Account, error) {
		before, err := database.One[Account](tx.Query(ctx, `
			SELECT id, code, name, type, subtype, system_key, cost_behaviour, cash_flow_category, description, is_active, 0::bigint AS balance_cents
			FROM accounts WHERE id = $1 FOR UPDATE`, id))
		if database.NotFound(err) {
			return before, httpx.NotFound("account")
		}
		if err != nil {
			return before, err
		}
		if in.IsActive != nil && !*in.IsActive && before.SystemKey != nil {
			return before, httpx.Unprocessable("system_account", "%s is used by the platform and cannot be archived", before.Name)
		}
		if in.IsActive != nil && !*in.IsActive {
			var bal int64
			if bal, err = h.svc.Balance(ctx, tx, id, time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC)); err != nil {
				return before, err
			}
			if bal != 0 {
				return before, httpx.Unprocessable("non_zero_balance", "move the balance off %s before archiving it", before.Name)
			}
		}
		after, err := database.One[Account](tx.Query(ctx, `
			UPDATE accounts SET
			  name = coalesce($2, name), code = coalesce($3, code),
			  cost_behaviour = CASE WHEN $4::text IS NULL THEN cost_behaviour WHEN $4 = '' THEN NULL ELSE $4 END,
			  cash_flow_category = CASE WHEN $5::text IS NULL THEN cash_flow_category WHEN $5 = '' THEN NULL ELSE $5 END,
			  description = coalesce($6, description), is_active = coalesce($7, is_active)
			WHERE id = $1
			RETURNING id, code, name, type, subtype, system_key, cost_behaviour, cash_flow_category, description, is_active, 0::bigint AS balance_cents`,
			id, in.Name, in.Code, in.CostBehaviour, in.CashFlowCategory, in.Description, in.IsActive))
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "account.update", "account", id.String(), before, after)
	})
}

// ---- tax rates -------------------------------------------------------------------------------

func (h *Handler) listTaxRates(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[TaxRate], error) {
		rows, err := database.Collect[TaxRate](tx.Query(ctx, `SELECT id, code, name, kind, rate_bp, is_active FROM tax_rates ORDER BY rate_bp DESC, code`))
		return httpx.List[TaxRate]{Data: rows}, err
	})
}

type TaxRateInput struct {
	Code   string `json:"code"`
	Name   string `json:"name"`
	Kind   string `json:"kind"`
	RateBP int64  `json:"rate_bp"`
}

func (in TaxRateInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("code", in.Code)
	v.Required("name", in.Name)
	v.OneOf("kind", in.Kind, "standard", "zero", "exempt", "no_vat")
	if in.RateBP < 0 || in.RateBP > 10000 {
		v.Add("rate_bp", "must be between 0 and 10000 basis points")
	}
	if in.Kind != "standard" && in.RateBP != 0 {
		v.Add("rate_bp", "only standard rates carry a percentage")
	}
	return v.Result()
}

func (h *Handler) createTaxRate(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in TaxRateInput) (TaxRate, error) {
		t, err := database.One[TaxRate](tx.Query(ctx, `
			INSERT INTO tax_rates (business_id, code, name, kind, rate_bp) VALUES ($1,$2,$3,$4,$5)
			RETURNING id, code, name, kind, rate_bp, is_active`, p.BusinessID, strings.ToUpper(in.Code), in.Name, in.Kind, in.RateBP))
		if err != nil {
			return t, err
		}
		return t, audit.Record(ctx, tx, "tax_rate.create", "tax_rate", t.ID.String(), nil, t)
	})
}

// ---- periods ---------------------------------------------------------------------------------

func (h *Handler) listPeriods(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Period], error) {
		rows, err := database.Collect[Period](tx.Query(ctx, `SELECT id, start_date, end_date, status, closed_at FROM accounting_periods ORDER BY start_date DESC`))
		return httpx.List[Period]{Data: rows}, err
	})
}

type ClosePeriodInput struct {
	Month string `json:"month"` // YYYY-MM
}

func (in ClosePeriodInput) Validate() map[string]string {
	if _, err := time.Parse("2006-01", in.Month); err != nil {
		return map[string]string{"month": "must be YYYY-MM"}
	}
	return nil
}

// closePeriod closes a month. Earlier open months must be closed first so the lock date is a
// single line in time.
func (h *Handler) closePeriod(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ClosePeriodInput) (Period, error) {
		m, _ := time.Parse("2006-01", in.Month)
		start := time.Date(m.Year(), m.Month(), 1, 0, 0, 0, 0, time.UTC)
		if start.AddDate(0, 1, 0).After(web.Today()) {
			return Period{}, httpx.Unprocessable("period_not_ended", "%s has not ended yet", start.Format("January 2006"))
		}
		var openBefore int
		if err := tx.QueryRow(ctx, `
			SELECT count(*) FROM accounting_periods WHERE status = 'open' AND start_date < $1
			  AND start_date >= (SELECT coalesce(min(entry_date), $1) FROM journal_entries)`, start).Scan(&openBefore); err != nil {
			return Period{}, err
		}
		if openBefore > 0 {
			return Period{}, httpx.Unprocessable("earlier_period_open", "close earlier periods with activity first")
		}
		per, err := database.One[Period](tx.Query(ctx, `
			INSERT INTO accounting_periods (business_id, start_date, end_date, status, closed_at, closed_by)
			VALUES ($1, $2, $3, 'closed', now(), $4)
			ON CONFLICT (business_id, start_date) DO UPDATE SET status = 'closed', closed_at = now(), closed_by = $4
			RETURNING id, start_date, end_date, status, closed_at`, p.BusinessID, start, start.AddDate(0, 1, -1), p.UserID))
		if err != nil {
			return per, err
		}
		return per, audit.Record(ctx, tx, "period.close", "accounting_period", per.ID.String(), nil, per)
	})
}

type ReopenInput struct {
	Reason string `json:"reason"`
}

func (in ReopenInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("reason", in.Reason)
	return v.Result()
}

func (h *Handler) reopenPeriod(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "periodID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ReopenInput) (Period, error) {
		var later int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM accounting_periods WHERE status = 'closed'
			AND start_date > (SELECT start_date FROM accounting_periods WHERE id = $1)`, id).Scan(&later); err != nil {
			return Period{}, err
		}
		if later > 0 {
			return Period{}, httpx.Unprocessable("later_period_closed", "reopen later periods first")
		}
		per, err := database.One[Period](tx.Query(ctx, `
			UPDATE accounting_periods SET status = 'open', closed_at = NULL, closed_by = NULL WHERE id = $1
			RETURNING id, start_date, end_date, status, closed_at`, id))
		if database.NotFound(err) {
			return per, httpx.NotFound("period")
		}
		if err != nil {
			return per, err
		}
		return per, audit.Record(ctx, tx, "period.reopen", "accounting_period", id.String(), nil, map[string]any{"reason": in.Reason})
	})
}

// ---- journal entries -------------------------------------------------------------------------

func (h *Handler) listEntries(w http.ResponseWriter, r *http.Request) {
	from, err1 := web.QDate(r, "from", time.Time{})
	to, err2 := web.QDate(r, "to", time.Date(9999, 1, 1, 0, 0, 0, 0, time.UTC))
	limit, err3 := web.QInt(r, "limit", 100, 1, 500)
	for _, e := range []error{err1, err2, err3} {
		if e != nil {
			httpx.Fail(w, r, e)
			return
		}
	}
	source := web.QString(r, "source_type")
	q := web.QString(r, "q")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Entry], error) {
		rows, err := database.Collect[Entry](tx.Query(ctx, entrySelect+`
			WHERE e.entry_date BETWEEN $1 AND $2 AND ($3 = '' OR e.source_type = $3)
			  AND ($4 = '' OR e.reference ILIKE '%' || $4 || '%' OR e.description ILIKE '%' || $4 || '%')
			ORDER BY e.entry_date DESC, e.entry_number DESC LIMIT $5`, from, to, source, q, limit))
		return httpx.List[Entry]{Data: rows}, err
	})
}

func (h *Handler) getEntry(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "entryID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Entry, error) {
		return h.svc.Get(ctx, tx, id)
	})
}

type ManualEntryInput struct {
	EntryDate      web.Date    `json:"entry_date"`
	Reference      string      `json:"reference"`
	Description    string      `json:"description"`
	IdempotencyKey string      `json:"idempotency_key"`
	Lines          []LineInput `json:"lines"`
}

func (in ManualEntryInput) Validate() map[string]string {
	v := validate.V{}
	if in.EntryDate.IsZero() {
		v.Add("entry_date", "is required")
	}
	v.Required("description", in.Description)
	v.MaxLen("description", in.Description, 500)
	v.MaxLen("reference", in.Reference, 60)
	if len(in.Lines) < 2 {
		v.Add("lines", "needs at least two lines")
	}
	if len(in.Lines) > 500 {
		v.Add("lines", "may have at most 500 lines")
	}
	return v.Result()
}

func (h *Handler) postEntry(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ManualEntryInput) (*Entry, error) {
		for i, l := range in.Lines {
			a, err := h.svc.AccountInfo(ctx, tx, l.AccountID)
			if err != nil {
				return nil, err
			}
			if a.Subtype == "receivable" || a.Subtype == "payable" {
				// Control accounts are driven by invoices, bills and payments so ageing stays true.
				if l.CustomerID == nil && l.SupplierID == nil {
					return nil, httpx.Invalid(map[string]string{fmt.Sprintf("lines[%d].account_id", i): a.Name + " is a control account; post through invoices, bills or payments, or tag the customer or supplier"})
				}
			}
		}
		e, err := h.svc.Post(ctx, tx, EntryInput{
			Date: in.EntryDate.Time, Reference: in.Reference, Description: in.Description, SourceType: "manual",
			IdempotencyKey: in.IdempotencyKey, Lines: in.Lines,
		})
		if err != nil {
			return nil, err
		}
		return e, audit.Record(ctx, tx, "journal.post", "journal_entry", e.ID.String(), nil, map[string]any{"reference": e.Reference, "total_cents": e.TotalCents})
	})
}

type ReverseInput struct {
	Date   web.Date `json:"date"`
	Reason string   `json:"reason"`
}

func (in ReverseInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("reason", in.Reason)
	return v.Result()
}

func (h *Handler) reverseEntry(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "entryID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ReverseInput) (*Entry, error) {
		orig, err := h.svc.Get(ctx, tx, id)
		if err != nil {
			return nil, err
		}
		if orig.SourceType != "manual" && orig.SourceType != "opening_balance" && orig.SourceType != "depreciation" {
			return nil, httpx.Unprocessable("document_entry", "this entry belongs to a %s; void or reverse the %s instead so the document stays in step", orig.SourceType, orig.SourceType)
		}
		return h.svc.Reverse(ctx, tx, id, in.Date.Time, in.Reason, "reversal")
	})
}

// ---- opening balances ------------------------------------------------------------------------

type OpeningBalanceInput struct {
	Date  web.Date `json:"date"`
	Lines []struct {
		AccountID uuid.UUID `json:"account_id"`
		Debit     int64     `json:"debit_cents"`
		Credit    int64     `json:"credit_cents"`
	} `json:"lines"`
}

func (in OpeningBalanceInput) Validate() map[string]string {
	v := validate.V{}
	if in.Date.IsZero() {
		v.Add("date", "is required")
	}
	if len(in.Lines) == 0 {
		v.Add("lines", "needs at least one balance")
	}
	return v.Result()
}

// openingBalances posts balances brought forward. Any difference goes to Opening balance
// equity, which an accountant clears once all balances are captured.
func (h *Handler) openingBalances(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in OpeningBalanceInput) (*Entry, error) {
		obe, err := h.svc.SystemAccount(ctx, tx, KeyOpeningBalance)
		if err != nil {
			return nil, err
		}
		var lines []LineInput
		var net int64
		for _, l := range in.Lines {
			a, err := h.svc.AccountInfo(ctx, tx, l.AccountID)
			if err != nil {
				return nil, err
			}
			if a.Type == "revenue" || a.Type == "expense" {
				return nil, httpx.Unprocessable("not_balance_sheet", "opening balances are for balance-sheet accounts; %s is a %s account", a.Name, a.Type)
			}
			lines = append(lines, LineInput{AccountID: l.AccountID, Debit: l.Debit, Credit: l.Credit, Description: "Opening balance"})
			net += l.Debit - l.Credit
		}
		if net > 0 {
			lines = append(lines, LineInput{AccountID: obe, Credit: net, Description: "Opening balance equity"})
		} else if net < 0 {
			lines = append(lines, LineInput{AccountID: obe, Debit: -net, Description: "Opening balance equity"})
		}
		e, err := h.svc.Post(ctx, tx, EntryInput{Date: in.Date.Time, Description: "Opening balances", SourceType: "opening_balance", Lines: lines})
		if err != nil {
			return nil, err
		}
		return e, audit.Record(ctx, tx, "ledger.opening_balances", "journal_entry", e.ID.String(), nil, map[string]any{"lines": len(lines)})
	})
}

// ---- ledger drill-down -----------------------------------------------------------------------

type LedgerLine struct {
	JournalEntryID uuid.UUID  `json:"journal_entry_id" db:"journal_entry_id"`
	LineID         uuid.UUID  `json:"line_id" db:"line_id"`
	EntryDate      web.Date   `json:"entry_date" db:"entry_date"`
	Reference      string     `json:"reference" db:"reference"`
	EntryDesc      string     `json:"entry_description" db:"entry_description"`
	LineDesc       *string    `json:"line_description" db:"line_description"`
	SourceType     string     `json:"source_type" db:"source_type"`
	SourceID       *uuid.UUID `json:"source_id" db:"source_id"`
	AccountID      uuid.UUID  `json:"account_id" db:"account_id"`
	AccountCode    string     `json:"account_code" db:"account_code"`
	AccountName    string     `json:"account_name" db:"account_name"`
	Debit          int64      `json:"debit_cents" db:"debit_cents"`
	Credit         int64      `json:"credit_cents" db:"credit_cents"`
	Running        int64      `json:"running_balance_cents" db:"running_balance_cents"`
}

type LedgerResult struct {
	From         web.Date          `json:"from"`
	To           web.Date          `json:"to"`
	OpeningCents int64             `json:"opening_balance_cents"`
	DebitCents   int64             `json:"total_debit_cents"`
	CreditCents  int64             `json:"total_credit_cents"`
	ClosingCents int64             `json:"closing_balance_cents"`
	Lines        []LedgerLine      `json:"lines"`
	Truncated    bool              `json:"truncated"`
	Filters      map[string]string `json:"filters"`
}

// ledgerLines is the drill-down behind every number on every report: the journal lines that
// make it up, filtered by account, account type or subtype, dimension and date.
func (h *Handler) ledgerLines(w http.ResponseWriter, r *http.Request) {
	from, err := web.QDate(r, "from", time.Date(1900, 1, 1, 0, 0, 0, 0, time.UTC))
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	to, err := web.QDate(r, "to", web.Today())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	filters := map[string]string{}
	ids := map[string]*uuid.UUID{}
	for _, k := range []string{"account_id", "project_id", "job_id", "cost_centre_id", "customer_id", "supplier_id", "tax_rate_id"} {
		v, err := web.QUUID(r, k)
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		ids[k] = v
		if v != nil {
			filters[k] = v.String()
		}
	}
	cashOnly := web.QString(r, "cash") == "true"
	if cashOnly {
		filters["cash"] = "true"
	}
	types := splitList(web.QString(r, "type"))
	subtypes := splitList(web.QString(r, "subtype"))
	if len(types) > 0 {
		filters["type"] = strings.Join(types, ",")
	}
	if len(subtypes) > 0 {
		filters["subtype"] = strings.Join(subtypes, ",")
	}
	const max = 2000
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (LedgerResult, error) {
		where := `($1::uuid IS NULL OR l.account_id = $1) AND ($2::uuid IS NULL OR l.project_id = $2)
			AND ($3::uuid IS NULL OR l.job_id = $3) AND ($4::uuid IS NULL OR l.cost_centre_id = $4)
			AND ($5::uuid IS NULL OR l.customer_id = $5) AND ($6::uuid IS NULL OR l.supplier_id = $6)
			AND (cardinality($7::text[]) = 0 OR a.type = ANY($7)) AND (cardinality($8::text[]) = 0 OR a.subtype = ANY($8))
			AND ($9::uuid IS NULL OR l.tax_rate_id = $9)
			AND (NOT $10::bool OR EXISTS (SELECT 1 FROM journal_lines bl JOIN accounts ba ON ba.id = bl.account_id
			                              WHERE bl.journal_entry_id = l.journal_entry_id AND ba.subtype = 'bank'))`
		args := []any{ids["account_id"], ids["project_id"], ids["job_id"], ids["cost_centre_id"], ids["customer_id"], ids["supplier_id"], types, subtypes, ids["tax_rate_id"], cashOnly}
		res := LedgerResult{From: web.D(from), To: web.D(to), Filters: filters}
		err := tx.QueryRow(ctx, `SELECT coalesce(sum(l.debit_cents - l.credit_cents),0)
			FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
			WHERE `+where+` AND e.entry_date < $11`, append(args, from)...).Scan(&res.OpeningCents)
		if err != nil {
			return res, err
		}
		res.Lines, err = database.Collect[LedgerLine](tx.Query(ctx, `
			SELECT e.id AS journal_entry_id, l.id AS line_id, e.entry_date, e.reference, e.description AS entry_description,
			       l.description AS line_description, e.source_type, e.source_id, l.account_id, a.code AS account_code,
			       a.name AS account_name, l.debit_cents, l.credit_cents,
			       $11::bigint + sum(l.debit_cents - l.credit_cents) OVER (ORDER BY e.entry_date, e.entry_number, l.line_no) AS running_balance_cents
			FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
			WHERE `+where+` AND e.entry_date BETWEEN $12 AND $13
			ORDER BY e.entry_date, e.entry_number, l.line_no LIMIT $14`, append(args, res.OpeningCents, from, to, max+1)...))
		if err != nil {
			return res, err
		}
		if len(res.Lines) > max {
			res.Lines, res.Truncated = res.Lines[:max], true
		}
		err = tx.QueryRow(ctx, `SELECT coalesce(sum(l.debit_cents),0), coalesce(sum(l.credit_cents),0)
			FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id JOIN accounts a ON a.id = l.account_id
			WHERE `+where+` AND e.entry_date BETWEEN $11 AND $12`, append(args, from, to)...).Scan(&res.DebitCents, &res.CreditCents)
		res.ClosingCents = res.OpeningCents + res.DebitCents - res.CreditCents
		return res, err
	})
}

func splitList(s string) []string {
	out := []string{}
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}
