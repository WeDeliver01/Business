package procurement

import (
	"context"
	"fmt"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/business"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/numbering"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

// ---- purchase requests -----------------------------------------------------------------------

type RequestLine struct {
	ID                 uuid.UUID  `json:"id" db:"id"`
	LineNo             int        `json:"line_no" db:"line_no"`
	ProductID          *uuid.UUID `json:"product_id" db:"product_id"`
	Description        string     `json:"description" db:"description"`
	Quantity           money.Qty  `json:"quantity" db:"quantity"`
	EstimatedUnitCents *int64     `json:"estimated_unit_cents" db:"estimated_unit_cents"`
}

type Request struct {
	ID             uuid.UUID     `json:"id" db:"id"`
	Number         string        `json:"number" db:"number"`
	Status         string        `json:"status" db:"status"`
	NeededBy       *web.Date     `json:"needed_by" db:"needed_by"`
	Justification  *string       `json:"justification" db:"justification"`
	CostCentreID   *uuid.UUID    `json:"cost_centre_id" db:"cost_centre_id"`
	ProjectID      *uuid.UUID    `json:"project_id" db:"project_id"`
	RequestedBy    uuid.UUID     `json:"requested_by" db:"requested_by"`
	RequesterName  string        `json:"requested_by_name" db:"requester_name"`
	DecidedByName  *string       `json:"decided_by_name" db:"decider_name"`
	DecidedAt      *time.Time    `json:"decided_at" db:"decided_at"`
	DecisionNote   *string       `json:"decision_note" db:"decision_note"`
	EstimatedCents int64         `json:"estimated_cents" db:"estimated_cents"`
	QuoteCount     int           `json:"quote_count" db:"quote_count"`
	CreatedAt      time.Time     `json:"created_at" db:"created_at"`
	Lines          []RequestLine `json:"lines,omitempty" db:"-"`
}

const requestSelect = `
	SELECT r.id, r.number, r.status, r.needed_by, r.justification, r.cost_centre_id, r.project_id, r.requested_by, u.full_name AS requester_name,
	       d.full_name AS decider_name, r.decided_at, r.decision_note, r.created_at,
	       coalesce((SELECT sum(round(l.quantity * coalesce(l.estimated_unit_cents, 0))) FROM purchase_request_lines l WHERE l.purchase_request_id = r.id), 0)::bigint AS estimated_cents,
	       (SELECT count(*) FROM supplier_quotes q WHERE q.purchase_request_id = r.id)::int AS quote_count
	FROM purchase_requests r JOIN users u ON u.id = r.requested_by LEFT JOIN users d ON d.id = r.decided_by`

func loadRequest(ctx context.Context, tx pgx.Tx, id uuid.UUID, lock bool) (*Request, error) {
	q := requestSelect + ` WHERE r.id = $1`
	if lock {
		q += ` FOR UPDATE OF r`
	}
	req, err := database.One[Request](tx.Query(ctx, q, id))
	if database.NotFound(err) {
		return nil, httpx.NotFound("purchase request")
	}
	if err != nil {
		return nil, err
	}
	req.Lines, err = database.Collect[RequestLine](tx.Query(ctx, `SELECT id, line_no, product_id, description, quantity, estimated_unit_cents
		FROM purchase_request_lines WHERE purchase_request_id = $1 ORDER BY line_no`, id))
	return &req, err
}

func (h *Handler) listRequests(w http.ResponseWriter, r *http.Request) {
	status := web.QString(r, "status")
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Request], error) {
		// People who can only raise requests see their own.
		mine := !p.Can(authz.ProcurementManage) && !p.Can(authz.ProcurementApprove)
		rows, err := database.Collect[Request](tx.Query(ctx, requestSelect+`
			WHERE ($1 = '' OR r.status = $1) AND (NOT $2 OR r.requested_by = $3) ORDER BY r.created_at DESC LIMIT 500`, status, mine, p.UserID))
		return httpx.List[Request]{Data: rows}, err
	})
}

func (h *Handler) getRequest(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Request, error) {
		req, err := loadRequest(ctx, tx, id, false)
		if err == nil && !p.Can(authz.ProcurementManage) && !p.Can(authz.ProcurementApprove) && req.RequestedBy != p.UserID {
			return nil, httpx.NotFound("purchase request")
		}
		return req, err
	})
}

type RequestInput struct {
	NeededBy      *web.Date  `json:"needed_by"`
	Justification *string    `json:"justification"`
	CostCentreID  *uuid.UUID `json:"cost_centre_id"`
	ProjectID     *uuid.UUID `json:"project_id"`
	Lines         []struct {
		ProductID          *uuid.UUID `json:"product_id"`
		Description        string     `json:"description"`
		Quantity           money.Qty  `json:"quantity"`
		EstimatedUnitCents *int64     `json:"estimated_unit_cents"`
	} `json:"lines"`
}

func (in RequestInput) Validate() map[string]string {
	v := validate.V{}
	if len(in.Lines) == 0 {
		v.Add("lines", "add at least one line")
	}
	for i, l := range in.Lines {
		if strings.TrimSpace(l.Description) == "" && l.ProductID == nil {
			v.Add(fmt.Sprintf("lines[%d].description", i), "is required")
		}
		if l.Quantity <= 0 {
			v.Add(fmt.Sprintf("lines[%d].quantity", i), "must be greater than zero")
		}
		if l.EstimatedUnitCents != nil && *l.EstimatedUnitCents < 0 {
			v.Add(fmt.Sprintf("lines[%d].estimated_unit_cents", i), "must not be negative")
		}
	}
	return v.Result()
}

func (h *Handler) createRequest(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in RequestInput) (*Request, error) {
		number, _, err := numbering.Next(ctx, tx, p.BusinessID, "PR")
		if err != nil {
			return nil, err
		}
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO purchase_requests (business_id, number, status, needed_by, justification, cost_centre_id, project_id, requested_by)
			VALUES ($1,$2,'submitted',$3,$4,$5,$6,$7) RETURNING id`, p.BusinessID, number, in.NeededBy, in.Justification, in.CostCentreID, in.ProjectID, p.UserID).Scan(&id); err != nil {
			return nil, err
		}
		for i, l := range in.Lines {
			desc := strings.TrimSpace(l.Description)
			if desc == "" {
				if err := tx.QueryRow(ctx, `SELECT name FROM products WHERE id = $1`, l.ProductID).Scan(&desc); err != nil {
					if database.NotFound(err) {
						return nil, httpx.Invalid(map[string]string{fmt.Sprintf("lines[%d].product_id", i): "product not found"})
					}
					return nil, err
				}
			}
			if _, err := tx.Exec(ctx, `INSERT INTO purchase_request_lines (business_id, purchase_request_id, line_no, product_id, description, quantity, estimated_unit_cents)
				VALUES ($1,$2,$3,$4,$5,$6,$7)`, p.BusinessID, id, i+1, l.ProductID, desc, l.Quantity, l.EstimatedUnitCents); err != nil {
				return nil, err
			}
		}
		if err := audit.Record(ctx, tx, "purchase_request.create", "purchase_request", id.String(), nil, in); err != nil {
			return nil, err
		}
		if err := business.Notify(ctx, tx, authz.ProcurementApprove, "purchase_request", "Purchase request "+number+" needs a decision",
			"", "/procurement/requests/"+id.String()); err != nil {
			return nil, err
		}
		return loadRequest(ctx, tx, id, false)
	})
}

type DecisionInput struct {
	Note string `json:"note"`
}

func (DecisionInput) Validate() map[string]string { return nil }

func (h *Handler) decideRequest(approve bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := web.ID(r, "id")
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in DecisionInput) (*Request, error) {
			req, err := loadRequest(ctx, tx, id, true)
			if err != nil {
				return nil, err
			}
			if req.Status != "submitted" {
				return nil, httpx.Conflict("already_decided", "this request is %s", req.Status)
			}
			if err := segregate(ctx, tx, p, req.RequestedBy, "request"); err != nil {
				return nil, err
			}
			status, action := "approved", "purchase_request.approve"
			if !approve {
				if strings.TrimSpace(in.Note) == "" {
					return nil, httpx.Invalid(map[string]string{"note": "give the requester a reason"})
				}
				status, action = "rejected", "purchase_request.reject"
			}
			if _, err := tx.Exec(ctx, `UPDATE purchase_requests SET status = $2, decided_by = $3, decided_at = now(), decision_note = nullif($4,'') WHERE id = $1`,
				id, status, p.UserID, strings.TrimSpace(in.Note)); err != nil {
				return nil, err
			}
			if err := audit.Record(ctx, tx, action, "purchase_request", id.String(), req.Status, in); err != nil {
				return nil, err
			}
			return loadRequest(ctx, tx, id, false)
		})
	}
}

func (h *Handler) cancelRequest(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Request, error) {
		req, err := loadRequest(ctx, tx, id, true)
		if err != nil {
			return nil, err
		}
		if req.RequestedBy != p.UserID && !p.Can(authz.ProcurementManage) {
			return nil, httpx.Forbidden("only the requester or a procurement manager can cancel this request")
		}
		if req.Status != "submitted" && req.Status != "approved" {
			return nil, httpx.Conflict("not_cancellable", "a %s request cannot be cancelled", req.Status)
		}
		if _, err := tx.Exec(ctx, `UPDATE purchase_requests SET status = 'cancelled' WHERE id = $1`, id); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "purchase_request.cancel", "purchase_request", id.String(), req.Status, nil); err != nil {
			return nil, err
		}
		return loadRequest(ctx, tx, id, false)
	})
}

// segregate stops people approving their own requests and orders. A business with only one
// person who can approve may still approve its own; the audit log records that it happened.
func segregate(ctx context.Context, tx pgx.Tx, p *authz.Principal, raisedBy uuid.UUID, what string) error {
	if raisedBy != p.UserID {
		return nil
	}
	var others bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM business_members m WHERE m.user_id <> $1 AND m.status = 'active'
		AND (m.role = 'owner' OR EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.role = m.role AND rp.permission = $2)))`,
		p.UserID, string(authz.ProcurementApprove)).Scan(&others); err != nil {
		return err
	}
	if others {
		return httpx.E(http.StatusForbidden, "segregation_of_duties", "someone else must approve a %s you raised", what)
	}
	return audit.Record(ctx, tx, "procurement.self_approval", "user", p.UserID.String(), nil, map[string]string{"reason": "only approver in the business", "what": what})
}

// ---- supplier quotes -------------------------------------------------------------------------

type QuoteLine struct {
	ID             uuid.UUID  `json:"id" db:"id"`
	LineNo         int        `json:"line_no" db:"line_no"`
	RequestLineID  *uuid.UUID `json:"request_line_id" db:"request_line_id"`
	Description    string     `json:"description" db:"description"`
	Quantity       money.Qty  `json:"quantity" db:"quantity"`
	UnitPriceCents int64      `json:"unit_price_cents" db:"unit_price_cents"`
	TaxRateID      uuid.UUID  `json:"tax_rate_id" db:"tax_rate_id"`
	RateBP         int64      `json:"tax_rate_bp" db:"rate_bp"`
}

type Quote struct {
	ID                uuid.UUID   `json:"id" db:"id"`
	PurchaseRequestID *uuid.UUID  `json:"purchase_request_id" db:"purchase_request_id"`
	SupplierID        uuid.UUID   `json:"supplier_id" db:"supplier_id"`
	SupplierName      string      `json:"supplier_name" db:"supplier_name"`
	QuoteReference    *string     `json:"quote_reference" db:"quote_reference"`
	QuoteDate         web.Date    `json:"quote_date" db:"quote_date"`
	ValidUntil        *web.Date   `json:"valid_until" db:"valid_until"`
	DeliveryFeeCents  int64       `json:"delivery_fee_cents" db:"delivery_fee_cents"`
	PaymentTermsDays  *int        `json:"payment_terms_days" db:"payment_terms_days"`
	LeadTimeDays      *int        `json:"lead_time_days" db:"lead_time_days"`
	Status            string      `json:"status" db:"status"`
	DocumentID        *uuid.UUID  `json:"document_id" db:"document_id"`
	PurchaseOrderID   *uuid.UUID  `json:"purchase_order_id" db:"purchase_order_id"`
	CreatedAt         time.Time   `json:"created_at" db:"created_at"`
	Lines             []QuoteLine `json:"lines" db:"-"`
	SubtotalCents     int64       `json:"subtotal_cents" db:"-"`
	TaxCents          int64       `json:"tax_cents" db:"-"`
	TotalCents        int64       `json:"total_cents" db:"-"`
}

const quoteSelect = `
	SELECT q.id, q.purchase_request_id, q.supplier_id, s.name AS supplier_name, q.quote_reference, q.quote_date, q.valid_until, q.delivery_fee_cents,
	       coalesce(q.payment_terms_days, s.payment_terms_days) AS payment_terms_days, q.lead_time_days, q.status, q.document_id, q.created_at,
	       (SELECT po.id FROM purchase_orders po WHERE po.supplier_quote_id = q.id AND po.status <> 'cancelled' LIMIT 1) AS purchase_order_id
	FROM supplier_quotes q JOIN suppliers s ON s.id = q.supplier_id`

func loadQuote(ctx context.Context, tx pgx.Tx, id uuid.UUID) (*Quote, error) {
	q, err := database.One[Quote](tx.Query(ctx, quoteSelect+` WHERE q.id = $1`, id))
	if database.NotFound(err) {
		return nil, httpx.NotFound("quote")
	}
	if err != nil {
		return nil, err
	}
	return &q, fillQuote(ctx, tx, &q)
}

// fillQuote loads lines and totals, delivery taxed at the first line's rate.
func fillQuote(ctx context.Context, tx pgx.Tx, q *Quote) error {
	var err error
	q.Lines, err = database.Collect[QuoteLine](tx.Query(ctx, `SELECT l.id, l.line_no, l.request_line_id, l.description, l.quantity, l.unit_price_cents,
		l.tax_rate_id, t.rate_bp FROM supplier_quote_lines l JOIN tax_rates t ON t.id = l.tax_rate_id WHERE l.supplier_quote_id = $1 ORDER BY l.line_no`, q.ID))
	if err != nil {
		return err
	}
	q.SubtotalCents, q.TaxCents = 0, 0
	for _, l := range q.Lines {
		a := money.PriceLine(l.Quantity, l.UnitPriceCents, 0, l.RateBP, false)
		q.SubtotalCents += a.Subtotal
		q.TaxCents += a.Tax
	}
	if q.DeliveryFeeCents > 0 && len(q.Lines) > 0 {
		a := money.PriceLine(money.QtyFromInt(1), q.DeliveryFeeCents, 0, q.Lines[0].RateBP, false)
		q.SubtotalCents += a.Subtotal
		q.TaxCents += a.Tax
	}
	q.TotalCents = q.SubtotalCents + q.TaxCents
	return nil
}

func (h *Handler) listQuotes(w http.ResponseWriter, r *http.Request) {
	req, err := web.QUUID(r, "purchase_request_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Quote], error) {
		rows, err := database.Collect[Quote](tx.Query(ctx, quoteSelect+` WHERE ($1::uuid IS NULL OR q.purchase_request_id = $1) ORDER BY q.quote_date DESC LIMIT 500`, req))
		for i := range rows {
			if err == nil {
				err = fillQuote(ctx, tx, &rows[i])
			}
		}
		return httpx.List[Quote]{Data: rows}, err
	})
}

func (h *Handler) getQuote(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Quote, error) {
		return loadQuote(ctx, tx, id)
	})
}

type QuoteInput struct {
	PurchaseRequestID *uuid.UUID `json:"purchase_request_id"`
	SupplierID        uuid.UUID  `json:"supplier_id"`
	QuoteReference    *string    `json:"quote_reference"`
	QuoteDate         web.Date   `json:"quote_date"`
	ValidUntil        *web.Date  `json:"valid_until"`
	DeliveryFeeCents  int64      `json:"delivery_fee_cents"`
	PaymentTermsDays  *int       `json:"payment_terms_days"`
	LeadTimeDays      *int       `json:"lead_time_days"`
	DocumentID        *uuid.UUID `json:"document_id"`
	Lines             []struct {
		RequestLineID  *uuid.UUID `json:"request_line_id"`
		Description    string     `json:"description"`
		Quantity       money.Qty  `json:"quantity"`
		UnitPriceCents int64      `json:"unit_price_cents"`
		TaxRateID      *uuid.UUID `json:"tax_rate_id"`
	} `json:"lines"`
}

func (in QuoteInput) Validate() map[string]string {
	v := validate.V{}
	if in.SupplierID == uuid.Nil {
		v.Add("supplier_id", "is required")
	}
	if in.QuoteDate.IsZero() {
		v.Add("quote_date", "is required")
	}
	if in.DeliveryFeeCents < 0 {
		v.Add("delivery_fee_cents", "must not be negative")
	}
	if len(in.Lines) == 0 {
		v.Add("lines", "add at least one line")
	}
	for i, l := range in.Lines {
		if strings.TrimSpace(l.Description) == "" {
			v.Add(fmt.Sprintf("lines[%d].description", i), "is required")
		}
		if l.Quantity <= 0 {
			v.Add(fmt.Sprintf("lines[%d].quantity", i), "must be greater than zero")
		}
		if l.UnitPriceCents < 0 {
			v.Add(fmt.Sprintf("lines[%d].unit_price_cents", i), "must not be negative")
		}
	}
	return v.Result()
}

func (h *Handler) createQuote(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in QuoteInput) (*Quote, error) {
		if in.PurchaseRequestID != nil {
			req, err := loadRequest(ctx, tx, *in.PurchaseRequestID, false)
			if err != nil {
				return nil, err
			}
			if req.Status != "approved" && req.Status != "submitted" {
				return nil, httpx.Conflict("request_closed", "the request is %s", req.Status)
			}
		}
		def, err := h.defaultRate(ctx, tx)
		if err != nil {
			return nil, err
		}
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO supplier_quotes (business_id, purchase_request_id, supplier_id, quote_reference, quote_date, valid_until,
			delivery_fee_cents, payment_terms_days, lead_time_days, document_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
			p.BusinessID, in.PurchaseRequestID, in.SupplierID, in.QuoteReference, in.QuoteDate, in.ValidUntil, in.DeliveryFeeCents, in.PaymentTermsDays,
			in.LeadTimeDays, in.DocumentID, p.UserID).Scan(&id); err != nil {
			return nil, err
		}
		for i, l := range in.Lines {
			rate := def
			if l.TaxRateID != nil {
				rate = *l.TaxRateID
			}
			if _, err := h.ledger.TaxRateFor(ctx, tx, rate); err != nil {
				return nil, err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO supplier_quote_lines (business_id, supplier_quote_id, line_no, request_line_id, description, quantity, unit_price_cents, tax_rate_id)
				VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, p.BusinessID, id, i+1, l.RequestLineID, strings.TrimSpace(l.Description), l.Quantity, l.UnitPriceCents, rate); err != nil {
				return nil, err
			}
		}
		if err := audit.Record(ctx, tx, "supplier_quote.create", "supplier_quote", id.String(), nil, in); err != nil {
			return nil, err
		}
		return loadQuote(ctx, tx, id)
	})
}

type QuoteComparison struct {
	RequestID      uuid.UUID  `json:"purchase_request_id"`
	VATRecoverable bool       `json:"vat_recoverable"`
	Quotes         []Quote    `json:"quotes"`
	Recommended    *uuid.UUID `json:"recommended_quote_id"`
	Reason         string     `json:"reason"`
}

// compareQuotes ranks the quotes for a request by cost (excluding VAT where it is claimable),
// ignoring expired quotes for the recommendation.
func (h *Handler) compareQuotes(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*QuoteComparison, error) {
		if _, err := loadRequest(ctx, tx, id, false); err != nil {
			return nil, err
		}
		c := &QuoteComparison{RequestID: id}
		if err := tx.QueryRow(ctx, `SELECT vat_registered FROM businesses WHERE id = app_business_id()`).Scan(&c.VATRecoverable); err != nil {
			return nil, err
		}
		quotes, err := database.Collect[Quote](tx.Query(ctx, quoteSelect+` WHERE q.purchase_request_id = $1 AND q.status <> 'rejected'`, id))
		if err != nil {
			return nil, err
		}
		for i := range quotes {
			if err := fillQuote(ctx, tx, &quotes[i]); err != nil {
				return nil, err
			}
		}
		cost := func(q Quote) int64 {
			if c.VATRecoverable {
				return q.SubtotalCents
			}
			return q.TotalCents
		}
		sort.SliceStable(quotes, func(i, j int) bool { return cost(quotes[i]) < cost(quotes[j]) })
		c.Quotes = quotes
		today := web.Today()
		for _, q := range quotes {
			if q.ValidUntil == nil || !q.ValidUntil.Before(today) {
				qid := q.ID
				c.Recommended = &qid
				c.Reason = fmt.Sprintf("lowest cost among current quotes: %s from %s", money.Format(cost(q)), q.SupplierName)
				break
			}
		}
		return c, nil
	})
}

type AcceptInput struct {
	OrderDate    *web.Date  `json:"order_date"`
	AccountID    *uuid.UUID `json:"account_id"`
	ExpectedDate *web.Date  `json:"expected_date"`
}

func (AcceptInput) Validate() map[string]string { return nil }

// acceptQuote turns a quote into a draft purchase order; other quotes on the same request are
// marked rejected.
func (h *Handler) acceptQuote(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in AcceptInput) (*Order, error) {
		q, err := loadQuote(ctx, tx, id)
		if err != nil {
			return nil, err
		}
		if q.Status != "received" {
			return nil, httpx.Conflict("quote_decided", "this quote is already %s", q.Status)
		}
		if q.ValidUntil != nil && q.ValidUntil.Before(web.Today()) {
			return nil, httpx.Conflict("quote_expired", "this quote expired on %s; ask the supplier to confirm the price", q.ValidUntil.Format("2006-01-02"))
		}
		var req *Request
		if q.PurchaseRequestID != nil {
			if req, err = loadRequest(ctx, tx, *q.PurchaseRequestID, true); err != nil {
				return nil, err
			}
			if req.Status != "approved" {
				return nil, httpx.Conflict("request_not_approved", "the purchase request must be approved first")
			}
		}
		oi := OrderInput{SupplierID: q.SupplierID, OrderDate: web.D(web.Today()), ExpectedDate: in.ExpectedDate, DeliveryFeeCents: q.DeliveryFeeCents}
		if in.OrderDate != nil {
			oi.OrderDate = *in.OrderDate
		}
		if oi.ExpectedDate == nil && q.LeadTimeDays != nil {
			d := web.D(oi.OrderDate.AddDate(0, 0, *q.LeadTimeDays))
			oi.ExpectedDate = &d
		}
		for _, l := range q.Lines {
			unit, rate := l.UnitPriceCents, l.TaxRateID
			ol := OrderLineInput{Description: l.Description, Quantity: l.Quantity, UnitPriceCents: &unit, TaxRateID: &rate, AccountID: in.AccountID}
			if l.RequestLineID != nil && req != nil {
				for _, rl := range req.Lines {
					if rl.ID == *l.RequestLineID {
						ol.ProductID = rl.ProductID
					}
				}
			}
			oi.Lines = append(oi.Lines, ol)
		}
		if req != nil {
			oi.CostCentreID, oi.ProjectID = req.CostCentreID, req.ProjectID
		}
		if f := oi.Validate(); f != nil {
			return nil, httpx.Invalid(f)
		}
		qid := id
		order, err := h.saveOrder(ctx, tx, p, nil, oi, q.PurchaseRequestID, &qid)
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE supplier_quotes SET status = 'accepted' WHERE id = $1`, id); err != nil {
			return nil, err
		}
		if q.PurchaseRequestID != nil {
			if _, err := tx.Exec(ctx, `UPDATE supplier_quotes SET status = 'rejected' WHERE purchase_request_id = $1 AND id <> $2 AND status = 'received'`,
				q.PurchaseRequestID, id); err != nil {
				return nil, err
			}
			if _, err := tx.Exec(ctx, `UPDATE purchase_requests SET status = 'ordered' WHERE id = $1`, q.PurchaseRequestID); err != nil {
				return nil, err
			}
		}
		if err := audit.Record(ctx, tx, "supplier_quote.accept", "supplier_quote", id.String(), nil, map[string]any{"purchase_order_id": order.ID}); err != nil {
			return nil, err
		}
		return order, nil
	})
}

func (h *Handler) rejectQuote(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Quote, error) {
		tag, err := tx.Exec(ctx, `UPDATE supplier_quotes SET status = 'rejected' WHERE id = $1 AND status = 'received'`, id)
		if err == nil && tag.RowsAffected() == 0 {
			return nil, httpx.Conflict("quote_decided", "only a received quote can be rejected")
		}
		if err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "supplier_quote.reject", "supplier_quote", id.String(), nil, nil); err != nil {
			return nil, err
		}
		return loadQuote(ctx, tx, id)
	})
}
