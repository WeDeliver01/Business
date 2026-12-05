package identity

import (
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/ratelimit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct {
	svc     *Service
	limiter *ratelimit.Limiter
}

func NewHandler(svc *Service) *Handler {
	per, burst := svc.cfg.AuthRatePerMin, svc.cfg.AuthBurst
	if per <= 0 {
		per, burst = 20, 10
	}
	return &Handler{svc: svc, limiter: ratelimit.New(per, burst)}
}

// PublicRoutes are reachable without a session, rate limited per IP.
func (h *Handler) PublicRoutes(r chi.Router) {
	r.Group(func(r chi.Router) {
		r.Use(h.limiter.Middleware(nil))
		r.Post("/auth/register", h.register)
		r.Post("/auth/login", h.login)
		r.Post("/auth/mfa/verify", h.verifyMFA)
		r.Post("/auth/refresh", h.refresh)
		r.Post("/auth/forgot-password", h.forgot)
		r.Post("/auth/reset-password", h.reset)
	})
}

// Routes need a session.
func (h *Handler) Routes(r chi.Router) {
	r.Post("/auth/logout", h.logout)
	r.Get("/me", h.me)
	r.Post("/me/password", h.changePassword)
	r.Post("/me/mfa/setup", h.setupMFA)
	r.Post("/me/mfa/enable", h.enableMFA)
	r.Post("/me/mfa/disable", h.disableMFA)
	r.Get("/me/sessions", h.sessions)
	r.Delete("/me/sessions/{sessionID}", h.revokeSession)
}

// Middleware authenticates by bearer token or the access cookie. Cookie-authenticated writes
// must carry X-Requested-With, which a cross-site form cannot set, so CSRF is not possible.
func (h *Handler) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token := ""
		viaCookie := false
		if a := r.Header.Get("Authorization"); strings.HasPrefix(a, "Bearer ") {
			token = strings.TrimPrefix(a, "Bearer ")
		} else if c, err := r.Cookie(AccessCookie); err == nil {
			token, viaCookie = c.Value, true
		}
		if token == "" {
			httpx.Fail(w, r, httpx.Unauthorized)
			return
		}
		if viaCookie && r.Method != http.MethodGet && r.Method != http.MethodHead && r.Header.Get(CSRFHeader) == "" {
			httpx.Fail(w, r, httpx.Forbidden("missing %s header", CSRFHeader))
			return
		}
		p, err := h.svc.Authenticate(r.Context(), token)
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		next.ServeHTTP(w, r.WithContext(authz.With(r.Context(), p)))
	})
}

func (h *Handler) setCookies(w http.ResponseWriter, t *Tokens) {
	http.SetCookie(w, &http.Cookie{Name: AccessCookie, Value: t.AccessToken, Path: "/", HttpOnly: true, Secure: h.svc.cfg.CookieSecure,
		SameSite: http.SameSiteLaxMode, Expires: t.AccessExpiresAt})
	http.SetCookie(w, &http.Cookie{Name: RefreshCookie, Value: t.RefreshToken, Path: "/api/v1/auth", HttpOnly: true, Secure: h.svc.cfg.CookieSecure,
		SameSite: http.SameSiteStrictMode, Expires: t.RefreshExpiresAt})
}

func (h *Handler) clearCookies(w http.ResponseWriter) {
	for _, c := range []struct{ name, path string }{{AccessCookie, "/"}, {RefreshCookie, "/api/v1/auth"}} {
		http.SetCookie(w, &http.Cookie{Name: c.name, Value: "", Path: c.path, HttpOnly: true, Secure: h.svc.cfg.CookieSecure, MaxAge: -1, Expires: time.Unix(0, 0)})
	}
}

// finish sets cookies and, for API clients that ask with ?tokens=body, returns the tokens.
func (h *Handler) finish(w http.ResponseWriter, r *http.Request, res *AuthResult, err error, status int) {
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if res.tokens != nil {
		h.setCookies(w, res.tokens)
		if r.URL.Query().Get("tokens") == "body" {
			res.Tokens = res.tokens
		}
	}
	httpx.JSON(w, status, res)
}

func (h *Handler) register(w http.ResponseWriter, r *http.Request) {
	var in RegisterInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	res, err := h.svc.Register(r.Context(), in, r.UserAgent())
	h.finish(w, r, res, err, http.StatusCreated)
}

func (h *Handler) login(w http.ResponseWriter, r *http.Request) {
	var in LoginInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	res, err := h.svc.Login(r.Context(), in, r.UserAgent())
	h.finish(w, r, res, err, http.StatusOK)
}

func (h *Handler) verifyMFA(w http.ResponseWriter, r *http.Request) {
	var in MFAVerifyInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	res, err := h.svc.VerifyMFA(r.Context(), in, r.UserAgent())
	h.finish(w, r, res, err, http.StatusOK)
}

func (h *Handler) refresh(w http.ResponseWriter, r *http.Request) {
	var in struct {
		RefreshToken string `json:"refresh_token"`
	}
	if r.ContentLength > 0 {
		if err := httpx.Decode(r, &in); err != nil {
			httpx.Fail(w, r, err)
			return
		}
	}
	if in.RefreshToken == "" {
		if c, err := r.Cookie(RefreshCookie); err == nil {
			in.RefreshToken = c.Value
		}
	}
	t, err := h.svc.Refresh(r.Context(), in.RefreshToken)
	if err != nil {
		h.clearCookies(w)
		httpx.Fail(w, r, err)
		return
	}
	h.finish(w, r, &AuthResult{tokens: t}, nil, http.StatusOK)
}

func (h *Handler) logout(w http.ResponseWriter, r *http.Request) {
	p := authz.From(r.Context())
	if err := h.svc.Logout(r.Context(), p.SessionID); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	h.clearCookies(w)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) forgot(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Email string `json:"email"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if err := h.svc.ForgotPassword(r.Context(), in.Email); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusAccepted, map[string]string{"status": "if an account exists for that email, a reset link is on its way"})
}

func (h *Handler) reset(w http.ResponseWriter, r *http.Request) {
	var in ResetInput
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if err := h.svc.ResetPassword(r.Context(), in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) me(w http.ResponseWriter, r *http.Request) {
	u, err := h.svc.Me(r.Context(), authz.From(r.Context()).UserID)
	httpx.Respond(w, r, 200, u, err)
}

func (h *Handler) changePassword(w http.ResponseWriter, r *http.Request) {
	var in struct {
		CurrentPassword string `json:"current_password"`
		NewPassword     string `json:"new_password"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	err := h.svc.ChangePassword(r.Context(), authz.From(r.Context()), in.CurrentPassword, in.NewPassword)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) setupMFA(w http.ResponseWriter, r *http.Request) {
	s, err := h.svc.SetupMFA(r.Context(), authz.From(r.Context()))
	httpx.Respond(w, r, 200, s, err)
}

func (h *Handler) enableMFA(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Code string `json:"code"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if err := h.svc.EnableMFA(r.Context(), authz.From(r.Context()), in.Code); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) disableMFA(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Password string `json:"password"`
		Code     string `json:"code"`
	}
	if err := httpx.Decode(r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if err := h.svc.DisableMFA(r.Context(), authz.From(r.Context()), in.Password, in.Code); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) sessions(w http.ResponseWriter, r *http.Request) {
	s, err := h.svc.Sessions(r.Context(), authz.From(r.Context()))
	httpx.Respond(w, r, 200, httpx.List[SessionInfo]{Data: s}, err)
}

func (h *Handler) revokeSession(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "sessionID")
	if err == nil {
		err = h.svc.RevokeSession(r.Context(), authz.From(r.Context()), id)
	}
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
