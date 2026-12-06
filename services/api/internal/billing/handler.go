package billing

import (
	"context"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct {
	db  *database.DB
	svc *Service
}

func NewHandler(db *database.DB, svc *Service) *Handler { return &Handler{db: db, svc: svc} }

func (h *Handler) Service() *Service { return h.svc }

// UserRoutes need a session but no business: a membership belongs to the person.
func (h *Handler) UserRoutes(r chi.Router) {
	r.Get("/me/membership", h.membership)
	r.Put("/me/membership/bill-to", h.updateBillTo)
	r.Get("/me/billing/invoices", h.invoices)
	r.Post("/me/billing/invoices", h.issue)
	r.Get("/me/billing/invoices/{invoiceID}", h.invoice)
	r.Post("/me/billing/invoices/{invoiceID}/cancel", h.cancel)
	r.Get("/me/billing/payments", h.payments)
}

// AdminRoutes are the payments desk, mounted in the platform console under /admin, behind its
// gate (platform admin on a two-step sign-in).
func (h *Handler) AdminRoutes(r chi.Router) {
	r.Get("/billing/invoices", h.adminInvoices)
	r.Get("/billing/invoices/{invoiceID}", h.adminInvoice)
	r.Post("/billing/invoices/{invoiceID}/payments", h.recordPayment)
	r.Post("/billing/invoices/{invoiceID}/cancel", h.adminCancel)
}

func (h *Handler) membership(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Membership, error) {
		return h.svc.Status(ctx, tx, p.UserID)
	})
}

func (h *Handler) updateBillTo(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in BillTo) (*Membership, error) {
		return h.svc.UpdateBillTo(ctx, tx, p.UserID, in)
	})
}

func (h *Handler) invoices(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Invoice], error) {
		rows, err := Invoices(ctx, tx, p.UserID)
		return httpx.List[Invoice]{Data: rows}, err
	})
}

// issue is the "pay for membership" button.
func (h *Handler) issue(w http.ResponseWriter, r *http.Request) {
	var in IssueInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	inv, err := h.svc.Issue(r.Context(), authz.From(r.Context()).UserID, in)
	httpx.Respond(w, r, 201, inv, err)
}

func (h *Handler) invoice(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "invoiceID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Invoice, error) {
		return GetInvoice(ctx, tx, id, &p.UserID)
	})
}

func (h *Handler) cancel(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "invoiceID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Invoice, error) {
		return h.svc.Cancel(ctx, tx, id, &p.UserID)
	})
}

func (h *Handler) payments(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Payment], error) {
		rows, err := Payments(ctx, tx, p.UserID)
		return httpx.List[Payment]{Data: rows}, err
	})
}

// ---- platform administrators -----------------------------------------------------------------

func requireAdmin(ctx context.Context, tx pgx.Tx, p *authz.Principal) error {
	ok, err := IsPlatformAdmin(ctx, tx, p.UserID)
	if err != nil {
		return err
	}
	if !ok {
		return httpx.Forbidden("only a platform administrator can do this")
	}
	return nil
}

func (h *Handler) adminInvoices(w http.ResponseWriter, r *http.Request) {
	status := web.QString(r, "status")
	if status != "" && status != "awaiting_payment" && status != "paid" && status != "cancelled" {
		httpx.Fail(w, r, httpx.BadRequest("invalid_query", "status must be awaiting_payment, paid or cancelled"))
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[AdminInvoice], error) {
		if err := requireAdmin(ctx, tx, p); err != nil {
			return httpx.List[AdminInvoice]{}, err
		}
		rows, err := AdminInvoices(ctx, tx, status)
		return httpx.List[AdminInvoice]{Data: rows}, err
	})
}

func (h *Handler) adminInvoice(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "invoiceID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Invoice, error) {
		if err := requireAdmin(ctx, tx, p); err != nil {
			return nil, err
		}
		return GetInvoice(ctx, tx, id, nil)
	})
}

func (h *Handler) recordPayment(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "invoiceID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var in RecordPaymentInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	inv, err := h.svc.RecordPayment(r.Context(), authz.From(r.Context()).UserID, id, in)
	httpx.Respond(w, r, 201, inv, err)
}

func (h *Handler) adminCancel(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "invoiceID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Invoice, error) {
		if err := requireAdmin(ctx, tx, p); err != nil {
			return nil, err
		}
		inv, err := h.svc.Cancel(ctx, tx, id, nil)
		if err != nil {
			return nil, err
		}
		return inv, ConsoleLog(ctx, tx, p.UserID, "invoice.cancel", inv.ID.String(), map[string]any{"number": inv.Number})
	})
}
