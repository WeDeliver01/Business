// Package doclines prices the lines of invoices, bills and purchase orders and turns them into
// journal lines. All three documents price the same way, so they share this code.
package doclines

import (
	"context"
	"fmt"
	"sort"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
)

type Side string

const (
	Sales     Side = "sales"
	Purchases Side = "purchases"
)

// Input is one line as a client sends it. Product fills in description, account, tax rate and
// price when they are omitted.
type Input struct {
	ProductID           *uuid.UUID `json:"product_id,omitempty"`
	PurchaseOrderLineID *uuid.UUID `json:"purchase_order_line_id,omitempty"`
	Description         string     `json:"description"`
	Quantity            money.Qty  `json:"quantity"`
	UnitPriceCents      *int64     `json:"unit_price_cents"`
	DiscountBP          int64      `json:"discount_bp"`
	AccountID           *uuid.UUID `json:"account_id"`
	TaxRateID           *uuid.UUID `json:"tax_rate_id"`
	CostCentreID        *uuid.UUID `json:"cost_centre_id,omitempty"`
	ProjectID           *uuid.UUID `json:"project_id,omitempty"`
	JobID               *uuid.UUID `json:"job_id,omitempty"`
}

// Line is a priced line, as stored and returned.
type Line struct {
	ID                  uuid.UUID  `json:"id" db:"id"`
	LineNo              int        `json:"line_no" db:"line_no"`
	ProductID           *uuid.UUID `json:"product_id" db:"product_id"`
	PurchaseOrderLineID *uuid.UUID `json:"purchase_order_line_id,omitempty" db:"purchase_order_line_id"`
	Description         string     `json:"description" db:"description"`
	Quantity            money.Qty  `json:"quantity" db:"quantity"`
	UnitPriceCents      int64      `json:"unit_price_cents" db:"unit_price_cents"`
	DiscountBP          int64      `json:"discount_bp" db:"discount_bp"`
	AccountID           uuid.UUID  `json:"account_id" db:"account_id"`
	AccountName         string     `json:"account_name" db:"account_name"`
	TaxRateID           uuid.UUID  `json:"tax_rate_id" db:"tax_rate_id"`
	TaxRateBP           int64      `json:"tax_rate_bp" db:"tax_rate_bp"`
	SubtotalCents       int64      `json:"subtotal_cents" db:"subtotal_cents"`
	TaxCents            int64      `json:"tax_cents" db:"tax_cents"`
	TotalCents          int64      `json:"total_cents" db:"total_cents"`
	CostCentreID        *uuid.UUID `json:"cost_centre_id" db:"cost_centre_id"`
	ProjectID           *uuid.UUID `json:"project_id" db:"project_id"`
	JobID               *uuid.UUID `json:"job_id" db:"job_id"`
}

type Totals struct {
	Subtotal int64
	Tax      int64
	Total    int64
}

type product struct {
	Name             string     `db:"name"`
	SalePriceCents   *int64     `db:"sale_price_cents"`
	CostPriceCents   *int64     `db:"cost_price_cents"`
	IncomeAccountID  *uuid.UUID `db:"income_account_id"`
	ExpenseAccountID *uuid.UUID `db:"expense_account_id"`
	TaxRateID        *uuid.UUID `db:"tax_rate_id"`
	IsActive         bool       `db:"is_active"`
}

// Price validates and prices lines. inclusive means unit prices include VAT.
func Price(ctx context.Context, tx pgx.Tx, l *ledger.Service, side Side, inclusive bool, in []Input) ([]Line, Totals, error) {
	if len(in) == 0 {
		return nil, Totals{}, httpx.Invalid(map[string]string{"lines": "add at least one line"})
	}
	if len(in) > 200 {
		return nil, Totals{}, httpx.Invalid(map[string]string{"lines": "at most 200 lines"})
	}
	out := make([]Line, 0, len(in))
	var t Totals
	for i, li := range in {
		f := func(field, msg string) error {
			return httpx.Invalid(map[string]string{fmt.Sprintf("lines[%d].%s", i, field): msg})
		}
		if li.ProductID != nil {
			p, err := database.One[product](tx.Query(ctx, `SELECT name, sale_price_cents, cost_price_cents, income_account_id, expense_account_id, tax_rate_id, is_active FROM products WHERE id = $1`, *li.ProductID))
			if database.NotFound(err) {
				return nil, t, f("product_id", "product not found")
			}
			if err != nil {
				return nil, t, err
			}
			if strings.TrimSpace(li.Description) == "" {
				li.Description = p.Name
			}
			if li.TaxRateID == nil {
				li.TaxRateID = p.TaxRateID
			}
			if side == Sales {
				if li.AccountID == nil {
					li.AccountID = p.IncomeAccountID
				}
				if li.UnitPriceCents == nil {
					li.UnitPriceCents = p.SalePriceCents
				}
			} else {
				if li.AccountID == nil {
					li.AccountID = p.ExpenseAccountID
				}
				if li.UnitPriceCents == nil {
					li.UnitPriceCents = p.CostPriceCents
				}
			}
		}
		if strings.TrimSpace(li.Description) == "" {
			return nil, t, f("description", "is required")
		}
		if li.Quantity <= 0 {
			return nil, t, f("quantity", "must be greater than zero")
		}
		if li.UnitPriceCents == nil || *li.UnitPriceCents < 0 {
			return nil, t, f("unit_price_cents", "is required and must not be negative")
		}
		if li.DiscountBP < 0 || li.DiscountBP > 10000 {
			return nil, t, f("discount_bp", "must be 0 to 10000")
		}
		if li.AccountID == nil {
			if side == Sales {
				id, err := l.SystemAccount(ctx, tx, ledger.KeySales)
				if err != nil {
					return nil, t, err
				}
				li.AccountID = &id
			} else {
				return nil, t, f("account_id", "choose the account this cost belongs to")
			}
		}
		acct, err := l.AccountInfo(ctx, tx, *li.AccountID)
		if err != nil {
			return nil, t, f("account_id", "account not found")
		}
		if !acct.IsActive {
			return nil, t, f("account_id", acct.Name+" is archived")
		}
		switch side {
		case Sales:
			if acct.Type != "revenue" {
				return nil, t, f("account_id", "sales lines go to a revenue account")
			}
		case Purchases:
			if acct.Type == "revenue" || acct.Type == "equity" || acct.Subtype == "bank" || acct.Subtype == "receivable" ||
				acct.Subtype == "payable" || acct.Subtype == "tax" {
				return nil, t, f("account_id", acct.Name+" cannot be used on a purchase line")
			}
		}
		if li.TaxRateID == nil {
			var id uuid.UUID
			if err := tx.QueryRow(ctx, `SELECT CASE WHEN b.vat_registered THEN (SELECT id FROM tax_rates WHERE code = 'STD')
				ELSE (SELECT id FROM tax_rates WHERE code = 'NONE') END FROM businesses b WHERE b.id = app_business_id()`).Scan(&id); err != nil {
				return nil, t, err
			}
			li.TaxRateID = &id
		}
		rate, err := l.TaxRateFor(ctx, tx, *li.TaxRateID)
		if err != nil {
			return nil, t, err
		}
		amt := money.PriceLine(li.Quantity, *li.UnitPriceCents, li.DiscountBP, rate.RateBP, inclusive)
		out = append(out, Line{LineNo: i + 1, ProductID: li.ProductID, PurchaseOrderLineID: li.PurchaseOrderLineID,
			Description: strings.TrimSpace(li.Description), Quantity: li.Quantity, UnitPriceCents: *li.UnitPriceCents,
			DiscountBP: li.DiscountBP, AccountID: acct.ID, AccountName: acct.Name, TaxRateID: rate.ID, TaxRateBP: rate.RateBP,
			SubtotalCents: amt.Subtotal, TaxCents: amt.Tax, TotalCents: amt.Total,
			CostCentreID: li.CostCentreID, ProjectID: li.ProjectID, JobID: li.JobID})
		t.Subtotal += amt.Subtotal
		t.Tax += amt.Tax
		t.Total += amt.Total
	}
	if t.Total <= 0 {
		return nil, t, httpx.Invalid(map[string]string{"lines": "the document total must be greater than zero"})
	}
	return out, t, nil
}

// Journal builds the lines of the posting for a priced document.
//
// Sales:     Dr receivable (total)  Cr revenue per line (subtotal)  Cr VAT output per rate
// Purchases: Dr cost per line (subtotal)  Dr VAT input per rate  Cr payable (total)
func Journal(ctx context.Context, tx pgx.Tx, l *ledger.Service, side Side, lines []Line, t Totals, contactID uuid.UUID, memo string) ([]ledger.LineInput, error) {
	var controlKey, vatKey string
	if side == Sales {
		controlKey, vatKey = ledger.KeyAR, ledger.KeyVATOutput
	} else {
		controlKey, vatKey = ledger.KeyAP, ledger.KeyVATInput
	}
	control, err := l.SystemAccount(ctx, tx, controlKey)
	if err != nil {
		return nil, err
	}
	vat, err := l.SystemAccount(ctx, tx, vatKey)
	if err != nil {
		return nil, err
	}
	out := []ledger.LineInput{}
	contact := contactID
	controlLine := ledger.LineInput{AccountID: control, Description: memo}
	if side == Sales {
		controlLine.Debit, controlLine.CustomerID = t.Total, &contact
		out = append(out, controlLine)
	}
	taxByRate := map[uuid.UUID]int64{}
	for _, ln := range lines {
		rate := ln.TaxRateID
		jl := ledger.LineInput{AccountID: ln.AccountID, Description: ln.Description, TaxRateID: &rate,
			CostCentreID: ln.CostCentreID, ProjectID: ln.ProjectID, JobID: ln.JobID}
		if side == Sales {
			jl.Credit, jl.CustomerID = ln.SubtotalCents, &contact
		} else {
			jl.Debit, jl.SupplierID = ln.SubtotalCents, &contact
		}
		out = append(out, jl)
		taxByRate[ln.TaxRateID] += ln.TaxCents
	}
	rates := make([]uuid.UUID, 0, len(taxByRate))
	for id := range taxByRate {
		rates = append(rates, id)
	}
	sort.Slice(rates, func(i, j int) bool { return rates[i].String() < rates[j].String() })
	for _, id := range rates {
		amt := taxByRate[id]
		if amt == 0 {
			continue
		}
		rid := id
		jl := ledger.LineInput{AccountID: vat, Description: "VAT", TaxRateID: &rid}
		if side == Sales {
			jl.Credit = amt
		} else {
			jl.Debit = amt
		}
		out = append(out, jl)
	}
	if side == Purchases {
		controlLine.Credit, controlLine.SupplierID = t.Total, &contact
		out = append(out, controlLine)
	}
	return out, nil
}
