package forecasting

import (
	"context"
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
	"github.com/wedeliver01/business-os/services/api/internal/platform/money"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct{ db *database.DB }

func NewHandler(db *database.DB) *Handler { return &Handler{db: db} }

func (h *Handler) Routes(r chi.Router) {
	view, manage := authz.Require(authz.ForecastsView), authz.Require(authz.ForecastsManage)
	r.With(view).Get("/forecast", h.forecast)
	r.With(view).Get("/forecast/compare", h.compare)
	r.With(view).Get("/forecast/scenarios", h.listScenarios)
	r.With(manage).Post("/forecast/scenarios", h.createScenario)
	r.With(view).Get("/forecast/scenarios/{id}", h.getScenario)
	r.With(manage).Put("/forecast/scenarios/{id}", h.updateScenario)
	r.With(manage).Delete("/forecast/scenarios/{id}", h.deleteScenario)
	r.With(manage).Post("/forecast/snapshots", h.snapshot)
	r.With(view).Get("/forecast/accuracy", h.accuracy)
}

func readOptions(r *http.Request) (Options, error) {
	asOf, err := web.QDate(r, "as_of", web.Today())
	if err != nil {
		return Options{}, err
	}
	horizon, err := web.QInt(r, "horizon", 90, 7, 365)
	if err != nil {
		return Options{}, err
	}
	return Options{AsOf: asOf, Horizon: horizon, IncludeRunRate: web.QString(r, "run_rate") != "false"}, nil
}

func (h *Handler) forecast(w http.ResponseWriter, r *http.Request) {
	o, err := readOptions(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	sid, err := web.QUUID(r, "scenario_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Forecast, error) {
		if sid != nil {
			s, err := loadScenario(ctx, tx, *sid)
			if err != nil {
				return nil, err
			}
			o.ScenarioID, o.ScenarioName, o.Assumptions = &s.ID, s.Name, s.Assumptions
			if r.URL.Query().Get("horizon") == "" {
				o.Horizon = s.HorizonDays
			}
		}
		return Build(ctx, tx, o)
	})
}

type Summary struct {
	ScenarioID    *uuid.UUID   `json:"scenario_id"`
	Name          string       `json:"name"`
	Checkpoints   []Checkpoint `json:"checkpoints"`
	Lowest        int64        `json:"lowest_cents"`
	LowestDate    web.Date     `json:"lowest_date"`
	FirstNegative *web.Date    `json:"first_negative_date"`
	TotalIn       int64        `json:"total_in_cents"`
	TotalOut      int64        `json:"total_out_cents"`
	Series        []Day        `json:"days"`
}

// compare runs the baseline and each named scenario over the same horizon.
func (h *Handler) compare(w http.ResponseWriter, r *http.Request) {
	o, err := readOptions(r)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	var ids []uuid.UUID
	for _, s := range strings.Split(web.QString(r, "scenario_ids"), ",") {
		if s = strings.TrimSpace(s); s == "" {
			continue
		}
		id, err := uuid.Parse(s)
		if err != nil {
			httpx.Fail(w, r, httpx.Invalid(map[string]string{"scenario_ids": "comma-separated scenario ids"}))
			return
		}
		ids = append(ids, id)
	}
	if len(ids) > 5 {
		httpx.Fail(w, r, httpx.Invalid(map[string]string{"scenario_ids": "compare at most five scenarios"}))
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Summary], error) {
		out := httpx.List[Summary]{Data: []Summary{}}
		run := func(o Options) error {
			f, err := Build(ctx, tx, o)
			if err != nil {
				return err
			}
			out.Data = append(out.Data, Summary{ScenarioID: f.ScenarioID, Name: f.ScenarioName, Checkpoints: f.Checkpoints, Lowest: f.Lowest,
				LowestDate: f.LowestDate, FirstNegative: f.FirstNegative, TotalIn: f.TotalIn, TotalOut: f.TotalOut, Series: f.Days})
			return nil
		}
		if err := run(o); err != nil {
			return out, err
		}
		for _, id := range ids {
			s, err := loadScenario(ctx, tx, id)
			if err != nil {
				return out, err
			}
			so := o
			so.ScenarioID, so.ScenarioName, so.Assumptions = &s.ID, s.Name, s.Assumptions
			if err := run(so); err != nil {
				return out, err
			}
		}
		return out, nil
	})
}

// ---- scenarios -------------------------------------------------------------------------------

type Scenario struct {
	ID          uuid.UUID    `json:"id" db:"id"`
	Name        string       `json:"name" db:"name"`
	Description *string      `json:"description" db:"description"`
	HorizonDays int          `json:"horizon_days" db:"horizon_days"`
	CreatedAt   time.Time    `json:"created_at" db:"created_at"`
	UpdatedAt   time.Time    `json:"updated_at" db:"updated_at"`
	Assumptions []Assumption `json:"assumptions" db:"-"`
}

func loadScenario(ctx context.Context, tx pgx.Tx, id uuid.UUID) (*Scenario, error) {
	s, err := database.One[Scenario](tx.Query(ctx, `SELECT id, name, description, horizon_days, created_at, updated_at FROM forecast_scenarios WHERE id = $1`, id))
	if database.NotFound(err) {
		return nil, httpx.NotFound("scenario")
	}
	if err != nil {
		return nil, err
	}
	s.Assumptions, err = database.Collect[Assumption](tx.Query(ctx, `SELECT id, kind, label, change_bp::bigint AS change_bp, delay_days, amount_cents,
		direction, frequency, start_date, customer_id FROM forecast_assumptions WHERE scenario_id = $1 ORDER BY kind, label`, id))
	return &s, err
}

func (h *Handler) listScenarios(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Scenario], error) {
		rows, err := database.Collect[Scenario](tx.Query(ctx, `SELECT id, name, description, horizon_days, created_at, updated_at FROM forecast_scenarios ORDER BY name`))
		for i := range rows {
			if err != nil {
				break
			}
			var s *Scenario
			if s, err = loadScenario(ctx, tx, rows[i].ID); err == nil {
				rows[i].Assumptions = s.Assumptions
			}
		}
		return httpx.List[Scenario]{Data: rows}, err
	})
}

func (h *Handler) getScenario(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Scenario, error) {
		return loadScenario(ctx, tx, id)
	})
}

type ScenarioInput struct {
	Name        string       `json:"name"`
	Description *string      `json:"description"`
	HorizonDays int          `json:"horizon_days"`
	Assumptions []Assumption `json:"assumptions"`
}

func (in *ScenarioInput) Validate() map[string]string {
	v := validate.V{}
	v.Required("name", in.Name)
	if in.HorizonDays == 0 {
		in.HorizonDays = 90
	}
	if in.HorizonDays < 7 || in.HorizonDays > 365 {
		v.Add("horizon_days", "must be between 7 and 365")
	}
	if len(in.Assumptions) > 50 {
		v.Add("assumptions", "at most 50 assumptions")
	}
	for i, a := range in.Assumptions {
		f := "assumptions." + itoa(i)
		if strings.TrimSpace(a.Label) == "" {
			v.Add(f+".label", "is required")
		}
		switch a.Kind {
		case "revenue_change", "cost_change":
			if a.ChangeBP == nil || *a.ChangeBP < -10000 || *a.ChangeBP > 100000 {
				v.Add(f+".change_bp", "give a change in basis points between -10000 and 100000")
			}
		case "payment_delay":
			if a.DelayDays == nil || *a.DelayDays < 0 || *a.DelayDays > 365 {
				v.Add(f+".delay_days", "give 0 to 365 days")
			}
		case "one_off", "recurring":
			if a.AmountCents == nil || *a.AmountCents <= 0 {
				v.Add(f+".amount_cents", "must be positive")
			}
			if a.Direction == nil || (*a.Direction != "inflow" && *a.Direction != "outflow") {
				v.Add(f+".direction", "use inflow or outflow")
			}
			if a.StartDate == nil {
				v.Add(f+".start_date", "is required")
			}
			if a.Kind == "recurring" && (a.Frequency == nil || !oneOf(*a.Frequency, "weekly", "monthly", "quarterly", "annually")) {
				v.Add(f+".frequency", "use weekly, monthly, quarterly or annually")
			}
		default:
			v.Add(f+".kind", "use revenue_change, cost_change, payment_delay, one_off or recurring")
		}
	}
	return v.Result()
}

func oneOf(s string, opts ...string) bool {
	for _, o := range opts {
		if s == o {
			return true
		}
	}
	return false
}

func writeAssumptions(ctx context.Context, tx pgx.Tx, businessID, scenarioID uuid.UUID, as []Assumption) error {
	if _, err := tx.Exec(ctx, `DELETE FROM forecast_assumptions WHERE scenario_id = $1`, scenarioID); err != nil {
		return err
	}
	for _, a := range as {
		if _, err := tx.Exec(ctx, `INSERT INTO forecast_assumptions (business_id, scenario_id, kind, label, change_bp, delay_days, amount_cents,
			direction, frequency, start_date, customer_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
			businessID, scenarioID, a.Kind, strings.TrimSpace(a.Label), a.ChangeBP, a.DelayDays, a.AmountCents, a.Direction, a.Frequency, a.StartDate, a.CustomerID); err != nil {
			return err
		}
	}
	return nil
}

func (h *Handler) createScenario(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ScenarioInput) (*Scenario, error) {
		var id uuid.UUID
		if err := tx.QueryRow(ctx, `INSERT INTO forecast_scenarios (business_id, name, description, horizon_days, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
			p.BusinessID, strings.TrimSpace(in.Name), in.Description, in.HorizonDays, p.UserID).Scan(&id); err != nil {
			return nil, err
		}
		if err := writeAssumptions(ctx, tx, p.BusinessID, id, in.Assumptions); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "forecast.scenario.create", "forecast_scenario", id.String(), nil, in); err != nil {
			return nil, err
		}
		return loadScenario(ctx, tx, id)
	})
}

func (h *Handler) updateScenario(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in ScenarioInput) (*Scenario, error) {
		before, err := loadScenario(ctx, tx, id)
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `UPDATE forecast_scenarios SET name = $2, description = $3, horizon_days = $4, updated_at = now() WHERE id = $1`,
			id, strings.TrimSpace(in.Name), in.Description, in.HorizonDays); err != nil {
			return nil, err
		}
		if err := writeAssumptions(ctx, tx, p.BusinessID, id, in.Assumptions); err != nil {
			return nil, err
		}
		if err := audit.Record(ctx, tx, "forecast.scenario.update", "forecast_scenario", id.String(), before, in); err != nil {
			return nil, err
		}
		return loadScenario(ctx, tx, id)
	})
}

func (h *Handler) deleteScenario(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 204, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		before, err := loadScenario(ctx, tx, id)
		if err != nil {
			return nil, err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM forecast_scenarios WHERE id = $1`, id); err != nil {
			return nil, err
		}
		return nil, audit.Record(ctx, tx, "forecast.scenario.delete", "forecast_scenario", id.String(), before, nil)
	})
}

// ---- accuracy --------------------------------------------------------------------------------

// snapshot records today's baseline prediction for 30, 60 and 90 days out. Run daily (the
// scheduler calls it); a second call on the same day replaces that day's predictions.
func (h *Handler) snapshot(w http.ResponseWriter, r *http.Request) {
	asOf, err := web.QDate(r, "as_of", web.Today())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Checkpoint], error) {
		cps, err := Snapshot(ctx, tx, p.BusinessID, asOf)
		return httpx.List[Checkpoint]{Data: cps}, err
	})
}

func Snapshot(ctx context.Context, tx pgx.Tx, businessID uuid.UUID, asOf time.Time) ([]Checkpoint, error) {
	f, err := Build(ctx, tx, Options{AsOf: asOf, Horizon: 90, IncludeRunRate: true})
	if err != nil {
		return nil, err
	}
	for _, c := range f.Checkpoints {
		if _, err := tx.Exec(ctx, `INSERT INTO forecast_snapshots (business_id, as_of, target_date, predicted_cash_cents) VALUES ($1,$2,$3,$4)
			ON CONFLICT (business_id, as_of, target_date) DO UPDATE SET predicted_cash_cents = EXCLUDED.predicted_cash_cents, created_at = now()`,
			businessID, asOf, c.Date, c.Closing); err != nil {
			return nil, err
		}
	}
	return f.Checkpoints, nil
}

type AccuracyRow struct {
	AsOf        web.Date `json:"as_of" db:"as_of"`
	TargetDate  web.Date `json:"target_date" db:"target_date"`
	HorizonDays int      `json:"horizon_days" db:"horizon_days"`
	Predicted   int64    `json:"predicted_cents" db:"predicted_cash_cents"`
	Actual      int64    `json:"actual_cents" db:"actual"`
	Error       int64    `json:"error_cents" db:"-"`
	ErrorBP     *int64   `json:"error_bp" db:"-"`
}

type Accuracy struct {
	Rows      []AccuracyRow  `json:"rows"`
	ByHorizon map[int]*int64 `json:"mean_absolute_error_bp_by_horizon"`
}

// accuracy compares past predictions with the bank balance the ledger shows on the target date.
func (h *Handler) accuracy(w http.ResponseWriter, r *http.Request) {
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Accuracy, error) {
		rows, err := database.Collect[AccuracyRow](tx.Query(ctx, `
			SELECT s.as_of, s.target_date, (s.target_date - s.as_of) AS horizon_days, s.predicted_cash_cents,
			  coalesce((SELECT sum(l.debit_cents - l.credit_cents) FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
			            JOIN accounts a ON a.id = l.account_id WHERE a.subtype = 'bank' AND e.entry_date <= s.target_date), 0)::bigint AS actual
			FROM forecast_snapshots s WHERE s.target_date <= $1 ORDER BY s.target_date DESC, s.as_of DESC LIMIT 500`, web.Today()))
		if err != nil {
			return nil, err
		}
		out := &Accuracy{Rows: rows, ByHorizon: map[int]*int64{}}
		sum, n := map[int]int64{}, map[int]int64{}
		for i := range out.Rows {
			x := &out.Rows[i]
			x.Error = x.Predicted - x.Actual
			if v, ok := money.Ratio(abs(x.Error), abs(x.Actual)); ok {
				x.ErrorBP = &v
				sum[x.HorizonDays] += v
				n[x.HorizonDays]++
			}
		}
		for k, s := range sum {
			v := s / n[k]
			out.ByHorizon[k] = &v
		}
		return out, nil
	})
}

func abs(v int64) int64 {
	if v < 0 {
		return -v
	}
	return v
}
