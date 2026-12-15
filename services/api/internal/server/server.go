// Package server wires every module into one HTTP handler.
package server

import (
	"context"
	"net/http"

	"github.com/wedeliver01/business-os/services/api/openapi"

	"github.com/go-chi/chi/v5"
	"github.com/wedeliver01/business-os/services/api/internal/billing"
	"github.com/wedeliver01/business-os/services/api/internal/business"
	"github.com/wedeliver01/business-os/services/api/internal/console"
	"github.com/wedeliver01/business-os/services/api/internal/funding"
	"github.com/wedeliver01/business-os/services/api/internal/identity"
	"github.com/wedeliver01/business-os/services/api/internal/intelligence"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/config"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/mailer"
	"github.com/wedeliver01/business-os/services/api/internal/platform/ratelimit"
	"github.com/wedeliver01/business-os/services/api/internal/privacy"
	"github.com/wedeliver01/business-os/services/api/internal/stores"
)

type Deps struct {
	Config config.Config
	DB     *database.DB
	Mailer mailer.Mailer
	// Jobs, when set, runs background work (scheduled store syncs) until it is cancelled.
	Jobs context.Context
}

// Module is anything that mounts routes under /businesses/{businessID}.
type Module interface{ Routes(r chi.Router) }

func New(d Deps) (http.Handler, error) {
	idSvc, err := identity.NewService(d.DB, d.Config, d.Mailer)
	if err != nil {
		return nil, err
	}
	idH := identity.NewHandler(idSvc)
	bizSvc := business.NewService(d.DB, d.Config, d.Mailer)
	billH := billing.NewHandler(d.DB, billing.NewService(d.DB, d.Config, d.Mailer))
	bizH := business.NewHandler(d.DB, bizSvc)
	led := ledger.NewService()
	consoleH := console.NewHandler(d.DB, d.Config, bizSvc, d.Mailer)
	privSvc := privacy.NewService(d.DB, d.Config, d.Mailer)
	privH := privacy.NewHandler(d.DB, privSvc)
	intelH := intelligence.NewHandler(d.DB)
	fundH := funding.NewHandler(d.DB, funding.NewService(d.DB, d.Config, d.Mailer, privSvc))

	modules := []Module{
		ledger.NewHandler(d.DB, led),
	}
	extra, err := extraModules(d, led)
	if err != nil {
		return nil, err
	}
	modules = append(modules, extra...)
	storesH, err := stores.NewHandler(d.DB, led, d.Config)
	if err != nil {
		return nil, err
	}
	modules = append(modules, storesH)
	if d.Jobs != nil {
		go storesH.Service().Run(d.Jobs)
		go billH.Service().Run(d.Jobs)
		go privSvc.Run(d.Jobs)
	}

	userLimiter := ratelimit.New(600, 120)

	r := chi.NewRouter()
	r.Use(httpx.RequestContext(d.Config.TrustProxyHeader), httpx.Recover, httpx.Logger, httpx.SecurityHeaders)
	r.Get("/healthz", func(w http.ResponseWriter, r *http.Request) { httpx.JSON(w, 200, map[string]string{"status": "ok"}) })
	r.Get("/readyz", func(w http.ResponseWriter, r *http.Request) {
		if err := d.DB.Pool.Ping(r.Context()); err != nil {
			httpx.JSON(w, 503, map[string]string{"status": "database unavailable"})
			return
		}
		httpx.JSON(w, 200, map[string]string{"status": "ready"})
	})
	r.Route("/api/v1", func(r chi.Router) {
		r.Get("/openapi.json", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "public, max-age=300")
			_, _ = w.Write(openapi.JSON)
		})
		idH.PublicRoutes(r)
		privH.PublicRoutes(r)   // legal documents are readable before signing up
		storesH.PublicRoutes(r) // custom stores push orders with their own key, not a session
		r.Group(func(r chi.Router) {
			r.Use(idH.Middleware)
			r.Use(userLimiter.Middleware(func(r *http.Request) string { return authz.From(r.Context()).UserID.String() }))
			idH.Routes(r)
			bizH.UserRoutes(r)
			billH.UserRoutes(r)
			privH.UserRoutes(r)
			// The platform console: platform admins on a second-factor session only.
			r.Route("/admin", func(r chi.Router) {
				r.Use(consoleH.Gate)
				consoleH.AdminRoutes(r)
				billH.AdminRoutes(r)
				privH.AdminRoutes(r)
				intelH.AdminRoutes(r)
				fundH.AdminRoutes(r)
			})
			r.Route("/businesses/{businessID}", func(r chi.Router) {
				r.Use(bizSvc.Membership)
				bizH.Routes(r)
				privH.Routes(r)
				intelH.Routes(r)
				fundH.Routes(r)
				for _, m := range modules {
					m.Routes(r)
				}
			})
		})
	})
	r.NotFound(func(w http.ResponseWriter, r *http.Request) { httpx.Fail(w, r, httpx.NotFound("route")) })
	r.MethodNotAllowed(func(w http.ResponseWriter, r *http.Request) {
		httpx.Fail(w, r, httpx.E(http.StatusMethodNotAllowed, "method_not_allowed", "method not allowed"))
	})
	return r, nil
}
