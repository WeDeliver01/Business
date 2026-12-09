package intelligence

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/wedeliver01/business-os/services/api/internal/platform/audit"
	"github.com/wedeliver01/business-os/services/api/internal/platform/authz"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct{ db *database.DB }

func NewHandler(db *database.DB) *Handler { return &Handler{db: db} }

func (h *Handler) Routes(r chi.Router) {
	view := authz.Require(authz.IntelligenceView)
	r.With(view).Get("/financial-health", h.health)
	r.With(view).Get("/financial-health/assessments", h.assessments)
	r.With(authz.Require(authz.IntelligenceManage)).Post("/financial-health/assessments", h.recordAssessment)
	r.With(view).Get("/financial-health/assessments/{assessmentID}", h.assessment)
	r.With(view).Get("/financial-summary", h.summary)
	r.With(view).Get("/cash-flow", h.cashFlow)
	r.With(view).Get("/profitability", h.profitability)
	r.With(view).Get("/liabilities", h.liabilities)
	r.With(view).Get("/funding-readiness", h.readiness)
}

// AdminRoutes manage the health score model. A model is configuration, not customer data.
func (h *Handler) AdminRoutes(r chi.Router) {
	r.Get("/governance/score-models", h.adminModels)
	r.Post("/governance/score-models", h.adminCreateModel)
	r.Post("/governance/score-models/{version}/activate", h.adminActivateModel)
}

func asOf(r *http.Request) (time.Time, error) {
	d, err := web.QDate(r, "as_of", web.Today())
	if err != nil {
		return d, err
	}
	if d.After(web.Today()) {
		return d, httpx.Invalid(map[string]string{"as_of": "cannot be in the future"})
	}
	return d, nil
}

func (h *Handler) health(w http.ResponseWriter, r *http.Request) {
	d, err := asOf(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*HealthAssessment, error) {
		return Health(ctx, tx, d)
	})
}

// metricsFor runs Metrics for some groups, as of the as_of parameter.
func (h *Handler) metricsFor(r *http.Request, groups ...string) func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Summary, error) {
	return func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Summary, error) {
		d, err := asOf(r)
		if err != nil {
			return nil, err
		}
		return Metrics(ctx, tx, d, groups...)
	}
}

func (h *Handler) summary(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Summary, error) {
		return h.metricsFor(r)(ctx, tx, p)
	})
}

func (h *Handler) cashFlow(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Summary, error) {
		return h.metricsFor(r, "cash_flow", "liquidity")(ctx, tx, p)
	})
}

func (h *Handler) profitability(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Summary, error) {
		return h.metricsFor(r, "revenue", "profitability", "performance")(ctx, tx, p)
	})
}

func (h *Handler) liabilities(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Summary, error) {
		return h.metricsFor(r, "debt")(ctx, tx, p)
	})
}

func (h *Handler) readiness(w http.ResponseWriter, r *http.Request) {
	d, err := asOf(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*FundingReadiness, error) {
		return Readiness(ctx, tx, d)
	})
}

// StoredAssessment is a recorded health assessment: the result exactly as it was calculated.
type StoredAssessment struct {
	ID                 uuid.UUID         `json:"id" db:"id"`
	AsOf               web.Date          `json:"as_of" db:"as_of"`
	ModelVersion       int               `json:"model_version" db:"model_version"`
	CalculationVersion string            `json:"calculation_version" db:"calculation_version"`
	Score              *int              `json:"score" db:"score"`
	Classification     string            `json:"classification" db:"classification"`
	Result             *HealthAssessment `json:"result,omitempty" db:"result"`
	RecordedBy         string            `json:"recorded_by" db:"recorded_by"`
	RecordedAt         time.Time         `json:"recorded_at" db:"recorded_at"`
}

const storedCols = `f.id, f.as_of, f.model_version, f.calculation_version, f.score, f.classification, %s AS result, u.full_name AS recorded_by, f.recorded_at
	FROM financial_health_assessments f JOIN users u ON u.id = f.recorded_by`

func storedSQL(withResult bool) string {
	if withResult {
		return strings.Replace(storedCols, "%s", "f.result", 1)
	}
	return strings.Replace(storedCols, "%s", "NULL::jsonb", 1)
}

func (h *Handler) assessments(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[StoredAssessment], error) {
		rows, err := database.Collect[StoredAssessment](tx.Query(ctx, `SELECT `+storedSQL(false)+` ORDER BY f.recorded_at DESC LIMIT 100`))
		return httpx.List[StoredAssessment]{Data: rows}, err
	})
}

func (h *Handler) assessment(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*StoredAssessment, error) {
		id, err := web.ID(r, "assessmentID")
		if err != nil {
			return nil, err
		}
		s, err := database.One[StoredAssessment](tx.Query(ctx, `SELECT `+storedSQL(true)+` WHERE f.id = $1`, id))
		return &s, err
	})
}

// Snapshot calculates the assessment as of a date and stores it.
func Snapshot(ctx context.Context, tx pgx.Tx, p *authz.Principal, d time.Time) (*HealthAssessment, uuid.UUID, error) {
	a, err := Health(ctx, tx, d)
	if err != nil {
		return nil, uuid.Nil, err
	}
	var id uuid.UUID
	if err := tx.QueryRow(ctx, `INSERT INTO financial_health_assessments (business_id, as_of, model_version, calculation_version, score, classification, result, recorded_by)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, p.BusinessID, d, a.ModelVersion, a.CalculationVersion, a.Score, a.Classification, a, p.UserID).Scan(&id); err != nil {
		return nil, uuid.Nil, err
	}
	return a, id, audit.Record(ctx, tx, "intelligence.assess", "financial_health_assessment", id.String(), nil,
		map[string]any{"as_of": d.Format("2006-01-02"), "score": a.Score, "model_version": a.ModelVersion})
}

func (h *Handler) recordAssessment(w http.ResponseWriter, r *http.Request) {
	d, err := asOf(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*StoredAssessment, error) {
		_, id, err := Snapshot(ctx, tx, p, d)
		if err != nil {
			return nil, err
		}
		s, err := database.One[StoredAssessment](tx.Query(ctx, `SELECT `+storedSQL(true)+` WHERE f.id = $1`, id))
		return &s, err
	})
}

// ---- console: score models -------------------------------------------------------------------

// ScoreModel is a stored version of the health score configuration.
type ScoreModel struct {
	Version     int             `json:"version" db:"version"`
	Weights     json.RawMessage `json:"weights" db:"weights"`
	Bands       json.RawMessage `json:"bands" db:"bands"`
	MinCoverage int             `json:"min_coverage" db:"min_coverage"`
	Notes       string          `json:"notes" db:"notes"`
	Status      string          `json:"status" db:"status"`
	CreatedAt   time.Time       `json:"created_at" db:"created_at"`
	ActivatedAt *time.Time      `json:"activated_at" db:"activated_at"`
}

// ScoreModels lists the versions and the categories a model must weight.
type ScoreModels struct {
	Data        []ScoreModel   `json:"data"`
	Categories  []CategoryRule `json:"categories"`
	Calculation string         `json:"calculation_version"`
}

// CategoryRule is a category and the rule that scores it.
type CategoryRule struct {
	Key   string `json:"key"`
	Label string `json:"label"`
	Rule  string `json:"rule"`
}

const modelCols = `version, weights, bands, min_coverage, notes, status, created_at, activated_at`

func (h *Handler) adminModels(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*ScoreModels, error) {
		rows, err := database.Collect[ScoreModel](tx.Query(ctx, `SELECT `+modelCols+` FROM health_score_models ORDER BY version DESC`))
		if err != nil {
			return nil, err
		}
		out := &ScoreModels{Data: rows, Calculation: CalculationVersion}
		for _, c := range categoryInfo {
			out.Categories = append(out.Categories, CategoryRule{Key: c.key, Label: c.label, Rule: c.rule})
		}
		return out, nil
	})
}

// ModelInput is a new draft model.
type ModelInput struct {
	Weights     map[string]int `json:"weights"`
	Bands       []Band         `json:"bands"`
	MinCoverage int            `json:"min_coverage"`
	Notes       string         `json:"notes"`
}

func (in *ModelInput) Validate() map[string]string {
	m := Model{Weights: in.Weights, Bands: in.Bands, MinCoverage: in.MinCoverage}
	errs := m.Validate()
	if strings.TrimSpace(in.Notes) == "" {
		errs["notes"] = "say why the model changes and who reviewed it"
	}
	return errs
}

func (h *Handler) adminCreateModel(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ModelInput) (*ScoreModel, error) {
		m, err := database.One[ScoreModel](tx.Query(ctx, `INSERT INTO health_score_models (version, weights, bands, min_coverage, notes, created_by)
			VALUES ((SELECT coalesce(max(version), 0) + 1 FROM health_score_models), $1, $2, $3, $4, $5) RETURNING `+modelCols,
			in.Weights, in.Bands, in.MinCoverage, strings.TrimSpace(in.Notes), p.UserID))
		if err != nil {
			return nil, err
		}
		return &m, audit.Platform(ctx, tx, "score_model.draft", "health_score_model", strconv.Itoa(m.Version), nil, in)
	})
}

func (h *Handler) adminActivateModel(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*ScoreModel, error) {
		version, err := strconv.Atoi(chi.URLParam(r, "version"))
		if err != nil {
			return nil, httpx.E(404, "not_found", "no such model")
		}
		var status string
		if err = tx.QueryRow(ctx, `SELECT status FROM health_score_models WHERE version = $1 FOR UPDATE`, version).Scan(&status); err != nil {
			return nil, err
		}
		if status != "draft" {
			return nil, httpx.E(409, "not_draft", "only a draft model can be activated")
		}
		if _, err := tx.Exec(ctx, `UPDATE health_score_models SET status = 'retired' WHERE status = 'active'`); err != nil {
			return nil, err
		}
		m, err := database.One[ScoreModel](tx.Query(ctx, `UPDATE health_score_models SET status = 'active', activated_by = $2, activated_at = now()
			WHERE version = $1 RETURNING `+modelCols, version, p.UserID))
		if err != nil {
			return nil, err
		}
		return &m, audit.Platform(ctx, tx, "score_model.activate", "health_score_model", strconv.Itoa(version), nil, nil)
	})
}
