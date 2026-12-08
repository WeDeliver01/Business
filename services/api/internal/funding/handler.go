package funding

import (
	"context"
	"net/http"
	"slices"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct {
	db  *database.DB
	svc *Service
}

func NewHandler(db *database.DB, svc *Service) *Handler { return &Handler{db: db, svc: svc} }

func (h *Handler) Routes(r chi.Router) {
	view := authz.Require(authz.FundingView)
	manage := authz.Require(authz.FundingManage)
	r.With(view).Get("/funding", h.overview)
	r.With(view).Get("/funding/interests", h.interests)
	r.With(manage).Post("/funding/interests", h.createInterest)
	r.With(view).Get("/funding/interests/{interestID}", h.interest)
	r.With(manage).Patch("/funding/interests/{interestID}", h.updateInterest)
	r.With(manage).Put("/funding/interests/{interestID}/review", h.setReview)
	r.With(manage).Post("/funding/interests/{interestID}/withdraw", h.withdrawInterest)
	r.With(view).Get("/funding/opportunities", h.opportunities)
	r.With(view).Get("/funding/recipients", h.recipients)
	r.With(view).Get("/funding/authorisations", h.authorisations)
	r.With(manage).Post("/funding/authorisations", h.authorise)
	r.With(manage).Post("/funding/authorisations/{authorisationID}/withdraw", h.withdrawAuthorisation)
	r.With(manage).Post("/funding/authorisations/{authorisationID}/disclose", h.disclose)
	r.With(view).Get("/funding/disclosures", h.disclosures)
	r.With(view, authz.Require(authz.IntelligenceView)).Get("/funding/package-preview", h.preview)
}

func (h *Handler) overview(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Overview, error) {
		return h.svc.Overview(ctx, tx, p)
	})
}

func (h *Handler) interests(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Interest], error) {
		rows, err := database.Collect[Interest](tx.Query(ctx, `SELECT `+interestCols+` ORDER BY i.created_at DESC`))
		for i := range rows {
			rows[i].derive()
		}
		return httpx.List[Interest]{Data: rows}, err
	})
}

func (h *Handler) interest(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Interest, error) {
		id, err := web.ID(r, "interestID")
		if err != nil {
			return nil, err
		}
		return interestByID(ctx, tx, id)
	})
}

// Submit registers interest and, once it is saved, confirms it by email.
func (s *Service) Submit(ctx context.Context, in InterestInput, ua string) (*Interest, error) {
	p := authz.From(ctx)
	if p == nil {
		return nil, httpx.Unauthorized
	}
	var out *Interest
	err := s.db.Tx(ctx, p.Scope(), func(tx pgx.Tx) error {
		var err error
		out, err = s.CreateInterest(ctx, tx, p, in, ua)
		return err
	})
	if err != nil {
		return nil, err
	}
	s.confirm(ctx, out)
	return out, nil
}

func (h *Handler) createInterest(w http.ResponseWriter, r *http.Request) {
	var in InterestInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	out, err := h.svc.Submit(r.Context(), in, r.UserAgent())
	httpx.Respond(w, r, http.StatusCreated, out, err)
}

func (h *Handler) updateInterest(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in UpdateInput) (*Interest, error) {
		id, err := web.ID(r, "interestID")
		if err != nil {
			return nil, err
		}
		return h.svc.UpdateInterest(ctx, tx, p, id, in)
	})
}

func (h *Handler) setReview(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ReviewInput) (*Interest, error) {
		id, err := web.ID(r, "interestID")
		if err != nil {
			return nil, err
		}
		return h.svc.SetReview(ctx, tx, p, id, in, r.UserAgent())
	})
}

func (h *Handler) withdrawInterest(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Interest, error) {
		id, err := web.ID(r, "interestID")
		if err != nil {
			return nil, err
		}
		return h.svc.WithdrawInterest(ctx, tx, p, id, r.UserAgent())
	})
}

func (h *Handler) opportunities(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Opportunity], error) {
		if !h.svc.cfg.Features.On(config.FundingMarketplace) {
			return httpx.List[Opportunity]{}, featureDisabled("the funding marketplace")
		}
		rows, err := published(ctx, tx)
		return httpx.List[Opportunity]{Data: rows}, err
	})
}

func (h *Handler) recipients(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Recipient], error) {
		if !h.svc.cfg.Features.On(config.ThirdPartySharing) {
			return httpx.List[Recipient]{}, featureDisabled("sharing information with funders")
		}
		rows, err := recipients(ctx, tx)
		return httpx.List[Recipient]{Data: rows}, err
	})
}

func (h *Handler) authorisations(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Authorisation], error) {
		rows, err := authorisations(ctx, tx, `ORDER BY a.authorised_at DESC`)
		return httpx.List[Authorisation]{Data: rows}, err
	})
}

func (h *Handler) authorise(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in AuthorisationInput) (*Authorisation, error) {
		return h.svc.Authorise(ctx, tx, p, in, r.UserAgent())
	})
}

func (h *Handler) withdrawAuthorisation(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Authorisation, error) {
		id, err := web.ID(r, "authorisationID")
		if err != nil {
			return nil, err
		}
		return h.svc.WithdrawAuthorisation(ctx, tx, p, id, r.UserAgent())
	})
}

func (h *Handler) disclose(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "authorisationID")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var in DiscloseInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	out, err := h.svc.Disclose(r.Context(), id, in)
	httpx.Respond(w, r, http.StatusCreated, out, err)
}

func (h *Handler) disclosures(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[DisclosureLog], error) {
		rows, err := database.Collect[DisclosureLog](tx.Query(ctx, `SELECT `+logCols+` ORDER BY l.disclosed_at DESC LIMIT 200`))
		return httpx.List[DisclosureLog]{Data: rows}, err
	})
}

// preview shows the business exactly what a package with these categories would hold. It is
// not a disclosure: nothing leaves the business.
func (h *Handler) preview(w http.ResponseWriter, r *http.Request) {
	cats := []string{}
	for _, c := range strings.Split(web.QString(r, "categories"), ",") {
		if c = strings.TrimSpace(c); c != "" {
			if !slices.Contains(DataCategories, c) {
				httpx.Fail(w, r, httpx.Invalid(map[string]string{"categories": "unknown category " + c}))
				return
			}
			cats = append(cats, c)
		}
	}
	if len(cats) == 0 {
		cats = DataCategories
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Package, error) {
		return BuildPackage(ctx, tx, cats, web.Today())
	})
}
