// Package cashbook is the owner's view of their money: what sits in each bank, savings, cash and
// investment account, what came in and from where, and the few hand entries an owner needs when
// there is no statement to import: moving money between accounts, bringing a balance up to date,
// and adding an income source. Every amount posts a balanced journal entry through the ledger
// service, so the figures here and in every report agree.
package cashbook

import (
	"context"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
	"github.com/wedeliver01/business-os/services/api/internal/reports"
)

type Handler struct {
	db     *database.DB
	ledger *ledger.Service
}

func NewHandler(db *database.DB, l *ledger.Service) *Handler { return &Handler{db: db, ledger: l} }

func (h *Handler) Routes(r chi.Router) {
	r.With(authz.Require(authz.BankingView)).Get("/money", h.summary)
	r.With(authz.Require(authz.BankingManage)).Post("/money/transfers", h.transfer)
	r.With(authz.Require(authz.BankingManage)).Post("/money/balance-updates", h.balanceUpdate)
	r.With(authz.Require(authz.TransactionsManage)).Post("/money/income-sources", h.addIncomeSource)
}

// MoneyAccount is one bank, savings, cash, investment or credit card account with its balance
// from the ledger. For a credit card the balance is what is owed.
type MoneyAccount struct {
	ID            uuid.UUID `json:"id" db:"id"`
	Name          string    `json:"name" db:"name"`
	BankName      *string   `json:"bank_name" db:"bank_name"`
	AccountType   string    `json:"account_type" db:"account_type"`
	LedgerAccount uuid.UUID `json:"ledger_account_id" db:"ledger_account_id"`
	BalanceCents  int64     `json:"balance_cents" db:"balance_cents"`
	LastEntryDate *web.Date `json:"last_entry_date" db:"last_entry_date"`
}

// IncomeSource is an income account with what it earned this month and this financial year
// (accrual: invoiced and directly recorded income, excluding VAT).
type IncomeSource struct {
	AccountID  uuid.UUID `json:"account_id" db:"account_id"`
	Code       string    `json:"code" db:"code"`
	Name       string    `json:"name" db:"name"`
	Subtype    string    `json:"subtype" db:"subtype"`
	MonthCents int64     `json:"month_cents" db:"month_cents"`
	YearCents  int64     `json:"year_cents" db:"year_cents"`
}

// Receipt is money that came in: a direct income entry or a customer payment.
type Receipt struct {
	ID              uuid.UUID `json:"id" db:"id"`
	Kind            string    `json:"kind" db:"kind"` // income or payment
	Date            web.Date  `json:"date" db:"date"`
	Description     string    `json:"description" db:"description"`
	From            *string   `json:"from" db:"from_name"`
	Source          *string   `json:"source" db:"source"`
	BankAccountName string    `json:"bank_account_name" db:"bank_account_name"`
	AmountCents     int64     `json:"amount_cents" db:"amount_cents"`
}

type Summary struct {
	AsOf             web.Date       `json:"as_of"`
	MonthFrom        web.Date       `json:"month_from"`
	YearFrom         web.Date       `json:"year_from"`
	AvailableCents   int64          `json:"available_cents"`   // current and cash accounts
	SavingsCents     int64          `json:"savings_cents"`     // savings accounts
	InvestmentsCents int64          `json:"investments_cents"` // investment accounts
	CardsOwedCents   int64          `json:"cards_owed_cents"`  // credit card balances owed
	NetCents         int64          `json:"net_cents"`         // all of the above, less cards
	ReceivedMonth    int64          `json:"received_month_cents"`
	ReceivedYear     int64          `json:"received_year_cents"`
	EarnedMonth      int64          `json:"earned_month_cents"`
	EarnedYear       int64          `json:"earned_year_cents"`
	Accounts         []MoneyAccount `json:"accounts"`
	Sources          []IncomeSource `json:"sources"`
	Recent           []Receipt      `json:"recent_receipts"`
}

func (h *Handler) summary(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Summary, error) {
		today := web.Today()
		var endMonth int
		if err := tx.QueryRow(ctx, `SELECT financial_year_end_month FROM businesses WHERE id = app_business_id()`).Scan(&endMonth); err != nil {
			return nil, err
		}
		month := time.Date(today.Year(), today.Month(), 1, 0, 0, 0, 0, time.UTC)
		year := reports.FinancialYearStart(today, endMonth)
		s := &Summary{AsOf: web.Date{Time: today}, MonthFrom: web.Date{Time: month}, YearFrom: web.Date{Time: year}}

		accts, err := database.Collect[MoneyAccount](tx.Query(ctx, `
			SELECT b.id, b.name, b.bank_name, b.account_type, b.ledger_account_id,
			       (CASE WHEN a.type = 'liability' THEN -1 ELSE 1 END) * coalesce(x.net, 0)::bigint AS balance_cents, x.last AS last_entry_date
			FROM bank_accounts b JOIN accounts a ON a.id = b.ledger_account_id
			LEFT JOIN LATERAL (SELECT sum(l.debit_cents - l.credit_cents) AS net, max(e.entry_date) AS last
			                   FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
			                   WHERE l.account_id = b.ledger_account_id AND e.entry_date <= $1) x ON true
			WHERE b.is_active
			ORDER BY CASE b.account_type WHEN 'current' THEN 1 WHEN 'cash' THEN 2 WHEN 'savings' THEN 3 WHEN 'investment' THEN 4 ELSE 5 END, b.name`, today))
		if err != nil {
			return nil, err
		}
		s.Accounts = accts
		for _, a := range accts {
			switch a.AccountType {
			case "savings":
				s.SavingsCents += a.BalanceCents
			case "investment":
				s.InvestmentsCents += a.BalanceCents
			case "credit_card":
				s.CardsOwedCents += a.BalanceCents
			default:
				s.AvailableCents += a.BalanceCents
			}
		}
		s.NetCents = s.AvailableCents + s.SavingsCents + s.InvestmentsCents - s.CardsOwedCents

		if p.Can(authz.ReportsView) || p.Can(authz.SalesView) || p.Can(authz.TransactionsManage) {
			src, err := database.Collect[IncomeSource](tx.Query(ctx, `
				SELECT a.id AS account_id, a.code, a.name, a.subtype,
				       coalesce(sum(l.credit_cents - l.debit_cents) FILTER (WHERE e.entry_date BETWEEN $1 AND $3), 0)::bigint AS month_cents,
				       coalesce(sum(l.credit_cents - l.debit_cents) FILTER (WHERE e.entry_date BETWEEN $2 AND $3), 0)::bigint AS year_cents
				FROM accounts a
				LEFT JOIN journal_lines l ON l.account_id = a.id
				LEFT JOIN journal_entries e ON e.id = l.journal_entry_id
				WHERE a.type = 'revenue' AND a.is_active
				GROUP BY a.id ORDER BY year_cents DESC, a.code`, month, year, today))
			if err != nil {
				return nil, err
			}
			s.Sources = src
			for _, x := range src {
				s.EarnedMonth += x.MonthCents
				s.EarnedYear += x.YearCents
			}
			if err := tx.QueryRow(ctx, `
				WITH r AS (
				  SELECT txn_date AS d, total_cents AS amt FROM transactions WHERE kind = 'income' AND status = 'posted'
				  UNION ALL
				  SELECT payment_date, amount_cents FROM payments WHERE direction = 'received' AND status = 'posted')
				SELECT coalesce(sum(amt) FILTER (WHERE d BETWEEN $1 AND $3), 0)::bigint, coalesce(sum(amt) FILTER (WHERE d BETWEEN $2 AND $3), 0)::bigint FROM r`,
				month, year, today).Scan(&s.ReceivedMonth, &s.ReceivedYear); err != nil {
				return nil, err
			}
			rec, err := database.Collect[Receipt](tx.Query(ctx, `
				SELECT id, kind, date, description, from_name, source, bank_account_name, amount_cents FROM (
				  SELECT t.id, 'income' AS kind, t.txn_date AS date, t.description, coalesce(t.contact_name, c.name) AS from_name, a.name AS source,
				         b.name AS bank_account_name, t.total_cents AS amount_cents, t.created_at
				  FROM transactions t JOIN bank_accounts b ON b.id = t.bank_account_id JOIN accounts a ON a.id = t.account_id
				  LEFT JOIN customers c ON c.id = t.customer_id
				  WHERE t.kind = 'income' AND t.status = 'posted'
				  UNION ALL
				  SELECT pm.id, 'payment', pm.payment_date, coalesce(pm.reference, 'Customer payment'), c.name, 'Customer payment',
				         b.name, pm.amount_cents, pm.created_at
				  FROM payments pm JOIN bank_accounts b ON b.id = pm.bank_account_id LEFT JOIN customers c ON c.id = pm.customer_id
				  WHERE pm.direction = 'received' AND pm.status = 'posted') x
				ORDER BY date DESC, created_at DESC LIMIT 12`))
			if err != nil {
				return nil, err
			}
			s.Recent = rec
		}
		if s.Sources == nil {
			s.Sources = []IncomeSource{}
		}
		if s.Recent == nil {
			s.Recent = []Receipt{}
		}
		return s, nil
	})
}

type account struct {
	id, ledgerID      uuid.UUID
	name, accountType string
}

func moneyAccount(ctx context.Context, tx pgx.Tx, id uuid.UUID, field string) (account, error) {
	var a account
	err := tx.QueryRow(ctx, `SELECT id, ledger_account_id, name, account_type FROM bank_accounts WHERE id = $1 AND is_active`, id).
		Scan(&a.id, &a.ledgerID, &a.name, &a.accountType)
	if database.NotFound(err) {
		return a, httpx.Invalid(map[string]string{field: "account not found or archived"})
	}
	return a, err
}

type TransferInput struct {
	Date          web.Date  `json:"date"`
	FromAccountID uuid.UUID `json:"from_account_id"`
	ToAccountID   uuid.UUID `json:"to_account_id"`
	AmountCents   int64     `json:"amount_cents"`
	Description   *string   `json:"description"`
}

func (in TransferInput) Validate() map[string]string {
	v := validate.V{}
	if in.Date.IsZero() {
		v.Add("date", "is required")
	}
	if in.FromAccountID == uuid.Nil {
		v.Add("from_account_id", "is required")
	}
	if in.ToAccountID == uuid.Nil {
		v.Add("to_account_id", "is required")
	} else if in.ToAccountID == in.FromAccountID {
		v.Add("to_account_id", "choose a different account")
	}
	v.Positive("amount_cents", in.AmountCents)
	return v.Result()
}

type Posted struct {
	JournalEntryID uuid.UUID `json:"journal_entry_id"`
	EntryNumber    int64     `json:"entry_number"`
	AmountCents    int64     `json:"amount_cents"`
	Description    string    `json:"description"`
}

// transfer moves money between two of the business's own accounts, such as cheque to savings,
// cash into the bank, a top-up of an investment, or paying off a credit card. Income and
// expenses are unchanged; only where the money sits moves.
func (h *Handler) transfer(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in TransferInput) (*Posted, error) {
		from, err := moneyAccount(ctx, tx, in.FromAccountID, "from_account_id")
		if err != nil {
			return nil, err
		}
		to, err := moneyAccount(ctx, tx, in.ToAccountID, "to_account_id")
		if err != nil {
			return nil, err
		}
		desc := "Transfer from " + from.name + " to " + to.name
		if in.Description != nil && strings.TrimSpace(*in.Description) != "" {
			desc = strings.TrimSpace(*in.Description)
		}
		id := uuid.New()
		e, err := h.ledger.Post(ctx, tx, ledger.EntryInput{Date: in.Date.Time, Description: desc, SourceType: "transfer", SourceID: &id,
			Lines: []ledger.LineInput{
				{AccountID: to.ledgerID, Debit: in.AmountCents, Description: "From " + from.name},
				{AccountID: from.ledgerID, Credit: in.AmountCents, Description: "To " + to.name},
			}})
		if err != nil {
			return nil, err
		}
		out := &Posted{JournalEntryID: e.ID, EntryNumber: e.EntryNumber, AmountCents: in.AmountCents, Description: desc}
		return out, audit.Record(ctx, tx, "money.transfer", "journal_entry", e.ID.String(), nil, in)
	})
}

// Reasons a balance changes without a statement line. Each says which account takes the other
// side of the entry.
var reasons = []string{"interest", "investment_return", "fees", "correction"}

type BalanceUpdateInput struct {
	AccountID    uuid.UUID `json:"account_id"`
	Date         web.Date  `json:"date"`
	BalanceCents int64     `json:"balance_cents"`
	Reason       string    `json:"reason"`
	Note         *string   `json:"note"`
}

func (in BalanceUpdateInput) Validate() map[string]string {
	v := validate.V{}
	if in.AccountID == uuid.Nil {
		v.Add("account_id", "is required")
	}
	if in.Date.IsZero() {
		v.Add("date", "is required")
	}
	v.OneOf("reason", in.Reason, reasons...)
	return v.Result()
}

type BalanceUpdate struct {
	Posted
	PreviousCents int64  `json:"previous_balance_cents"`
	NewCents      int64  `json:"new_balance_cents"`
	CounterName   string `json:"counter_account_name"`
}

// balanceUpdate brings an account to the balance the owner sees today, posting the difference to
// interest received, investment gains and losses, bank charges or opening balance equity.
func (h *Handler) balanceUpdate(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in BalanceUpdateInput) (*BalanceUpdate, error) {
		acct, err := moneyAccount(ctx, tx, in.AccountID, "account_id")
		if err != nil {
			return nil, err
		}
		liability := acct.accountType == "credit_card"
		sign := int64(1)
		if liability {
			sign = -1
		}
		var current int64
		if err := tx.QueryRow(ctx, `SELECT coalesce(sum(l.debit_cents - l.credit_cents), 0) FROM journal_lines l
			JOIN journal_entries e ON e.id = l.journal_entry_id WHERE l.account_id = $1 AND e.entry_date <= $2`, acct.ledgerID, in.Date).Scan(&current); err != nil {
			return nil, err
		}
		current *= sign
		diff := in.BalanceCents - current
		if diff == 0 {
			return nil, httpx.Unprocessable("no_change", "the balance on %s is already %s", in.Date.Format("2 Jan 2006"), rands(current))
		}
		debit := sign * diff // positive: the account is debited
		var counter uuid.UUID
		var counterName string
		switch in.Reason {
		case "interest":
			if liability || debit < 0 {
				return nil, httpx.Invalid(map[string]string{"reason": "interest received raises a balance; use fees or a correction for a decrease"})
			}
			counter, counterName, err = h.findOrCreate(ctx, tx, "Interest received", "revenue", "other_income", 4600, 4649)
		case "investment_return":
			if liability {
				return nil, httpx.Invalid(map[string]string{"reason": "a credit card has no investment return"})
			}
			counter, counterName, err = h.findOrCreate(ctx, tx, "Investment gains and losses", "revenue", "other_income", 4650, 4699)
		case "fees":
			if debit > 0 {
				return nil, httpx.Invalid(map[string]string{"reason": "fees lower a balance (or raise what a card owes); use interest or a correction instead"})
			}
			counter, err = h.ledger.SystemAccount(ctx, tx, ledger.KeyBankCharges)
			counterName = "Bank charges"
		case "correction":
			counter, err = h.ledger.SystemAccount(ctx, tx, ledger.KeyOpeningBalance)
			counterName = "Opening balance equity"
		}
		if err != nil {
			return nil, err
		}
		label := map[string]string{"interest": "Interest", "investment_return": "Investment return", "fees": "Fees", "correction": "Balance correction"}[in.Reason]
		desc := label + ": " + acct.name
		if in.Note != nil && strings.TrimSpace(*in.Note) != "" {
			desc += " (" + strings.TrimSpace(*in.Note) + ")"
		}
		amt := debit
		lines := []ledger.LineInput{{AccountID: acct.ledgerID, Debit: amt, Description: desc}, {AccountID: counter, Credit: amt, Description: desc}}
		if amt < 0 {
			lines = []ledger.LineInput{{AccountID: acct.ledgerID, Credit: -amt, Description: desc}, {AccountID: counter, Debit: -amt, Description: desc}}
		}
		id := uuid.New()
		e, err := h.ledger.Post(ctx, tx, ledger.EntryInput{Date: in.Date.Time, Description: desc, SourceType: "balance_update", SourceID: &id, Lines: lines})
		if err != nil {
			return nil, err
		}
		out := &BalanceUpdate{Posted: Posted{JournalEntryID: e.ID, EntryNumber: e.EntryNumber, AmountCents: diff, Description: desc},
			PreviousCents: current, NewCents: in.BalanceCents, CounterName: counterName}
		return out, audit.Record(ctx, tx, "money.balance_update", "journal_entry", e.ID.String(), nil, in)
	})
}

// findOrCreate returns the active account with this name and type, creating it with the next free
// code in the range when the business has none.
func (h *Handler) findOrCreate(ctx context.Context, tx pgx.Tx, name, typ, subtype string, from, to int) (uuid.UUID, string, error) {
	var id uuid.UUID
	err := tx.QueryRow(ctx, `SELECT id FROM accounts WHERE lower(name) = lower($1) AND type = $2 AND is_active ORDER BY code LIMIT 1`, name, typ).Scan(&id)
	if err == nil {
		return id, name, nil
	}
	if !database.NotFound(err) {
		return id, name, err
	}
	code, err := nextCode(ctx, tx, from, to)
	if err != nil {
		return id, name, err
	}
	err = tx.QueryRow(ctx, `INSERT INTO accounts (business_id, code, name, type, subtype) VALUES (app_business_id(), $1, $2, $3, $4) RETURNING id`,
		code, name, typ, subtype).Scan(&id)
	return id, name, err
}

func nextCode(ctx context.Context, tx pgx.Tx, from, to int) (string, error) {
	var code int
	if err := tx.QueryRow(ctx, `SELECT coalesce(max(code::int), $1 - 1) + 1 FROM accounts WHERE code ~ '^[0-9]+$' AND code::int BETWEEN $1 AND $2`, from, to).Scan(&code); err != nil {
		return "", err
	}
	if code > to {
		return "", httpx.Unprocessable("codes_full", "no free account code between %d and %d; add the account in the chart of accounts", from, to)
	}
	return fmt.Sprint(code), nil
}

type IncomeSourceInput struct {
	Name  string `json:"name"`
	Other bool   `json:"other"` // income outside trading, such as interest, grants or rental
}

func (in IncomeSourceInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("name", in.Name)
	v.MaxLen("name", in.Name, 80)
	return v.Result()
}

// addIncomeSource adds an income account, such as "Consulting" or "Product sales", so income can
// be recorded and reported by where it comes from.
func (h *Handler) addIncomeSource(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in IncomeSourceInput) (*IncomeSource, error) {
		name := strings.TrimSpace(in.Name)
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM accounts WHERE lower(name) = lower($1) AND type = 'revenue')`, name).Scan(&exists); err != nil {
			return nil, err
		}
		if exists {
			return nil, httpx.Invalid(map[string]string{"name": "an income source with this name already exists"})
		}
		subtype, from, to := "revenue", 4100, 4499
		if in.Other {
			subtype, from, to = "other_income", 4700, 4999
		}
		code, err := nextCode(ctx, tx, from, to)
		if err != nil {
			return nil, err
		}
		var src IncomeSource
		if err := tx.QueryRow(ctx, `INSERT INTO accounts (business_id, code, name, type, subtype) VALUES (app_business_id(), $1, $2, 'revenue', $3) RETURNING id, code, name, subtype`,
			code, name, subtype).Scan(&src.AccountID, &src.Code, &src.Name, &src.Subtype); err != nil {
			return nil, err
		}
		return &src, audit.Record(ctx, tx, "income_source.create", "account", src.AccountID.String(), nil, in)
	})
}

func rands(c int64) string {
	neg := c < 0
	if neg {
		c = -c
	}
	s := fmt.Sprintf("R%d.%02d", c/100, c%100)
	if neg {
		return "-" + s
	}
	return s
}
