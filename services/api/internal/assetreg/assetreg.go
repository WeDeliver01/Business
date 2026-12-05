// Package assetreg is the operational asset register: what the business owns, where it is, who
// has it, its condition and its maintenance. It never posts to the ledger. Capitalisation and
// depreciation live in fixed-asset accounting (the assets table, Finance workspace); a register
// entry can link to its fixed-asset record so each side can open the other.
package assetreg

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
	"github.com/wedeliver01/business-os/services/api/internal/platform/numbering"
	"github.com/wedeliver01/business-os/services/api/internal/platform/validate"
	"github.com/wedeliver01/business-os/services/api/internal/platform/web"
)

type Handler struct{ db *database.DB }

func NewHandler(db *database.DB) *Handler { return &Handler{db: db} }

func (h *Handler) Routes(r chi.Router) {
	member := authz.Require(authz.DashboardView)
	manage := authz.Require(authz.AssetsManage)
	r.With(member).Get("/asset-register", h.list)
	r.With(manage).Post("/asset-register", h.create)
	r.With(member).Get("/asset-register/{id}", h.get)
	r.With(manage).Patch("/asset-register/{id}", h.update)
	r.With(manage).Post("/asset-register/{id}/maintenance", h.addMaintenance)
}

var statuses = []string{"planned", "active", "in_maintenance", "retired", "disposed", "written_off"}
var conditions = []string{"new", "good", "fair", "poor", "broken"}

type Asset struct {
	ID                      uuid.UUID  `json:"id" db:"id"`
	Tag                     string     `json:"tag" db:"tag"`
	Name                    string     `json:"name" db:"name"`
	Category                string     `json:"category" db:"category"`
	SerialNumber            *string    `json:"serial_number" db:"serial_number"`
	Status                  string     `json:"status" db:"status"`
	Condition               *string    `json:"condition" db:"condition"`
	Location                *string    `json:"location" db:"location"`
	CustodianID             *uuid.UUID `json:"custodian_id" db:"custodian_id"`
	CustodianName           *string    `json:"custodian_name" db:"custodian_name"`
	CustodianUserID         *uuid.UUID `json:"-" db:"custodian_user_id"`
	SupplierID              *uuid.UUID `json:"supplier_id" db:"supplier_id"`
	SupplierName            *string    `json:"supplier_name" db:"supplier_name"`
	PurchaseDate            *web.Date  `json:"purchase_date" db:"purchase_date"`
	PurchaseValueCents      *int64     `json:"purchase_value_cents" db:"purchase_value_cents"`
	WarrantyExpires         *web.Date  `json:"warranty_expires" db:"warranty_expires"`
	MaintenanceIntervalDays *int       `json:"maintenance_interval_days" db:"maintenance_interval_days"`
	NextMaintenanceDate     *web.Date  `json:"next_maintenance_date" db:"next_maintenance_date"`
	MaintenanceDue          bool       `json:"maintenance_due" db:"maintenance_due"`
	WarrantyExpiringSoon    bool       `json:"warranty_expiring_soon" db:"warranty_expiring_soon"`
	FixedAssetID            *uuid.UUID `json:"fixed_asset_id" db:"fixed_asset_id"`
	Notes                   *string    `json:"notes" db:"notes"`
	CreatedAt               time.Time  `json:"created_at" db:"created_at"`
	UpdatedAt               time.Time  `json:"updated_at" db:"updated_at"`
}

const assetSelect = `
	SELECT a.id, a.tag, a.name, a.category, a.serial_number, a.status, a.condition, a.location, a.custodian_id, e.full_name AS custodian_name,
	       e.user_id AS custodian_user_id, a.supplier_id, s.name AS supplier_name, a.purchase_date, a.purchase_value_cents, a.warranty_expires,
	       a.maintenance_interval_days, a.next_maintenance_date, a.fixed_asset_id, a.notes, a.created_at, a.updated_at,
	       (a.status IN ('active','in_maintenance') AND a.next_maintenance_date IS NOT NULL AND a.next_maintenance_date <= $1::date) AS maintenance_due,
	       (a.status = 'active' AND a.warranty_expires IS NOT NULL AND a.warranty_expires BETWEEN $1::date AND $1::date + 60) AS warranty_expiring_soon
	FROM asset_register a LEFT JOIN employees e ON e.id = a.custodian_id LEFT JOIN suppliers s ON s.id = a.supplier_id`

// Values (purchase value) are shown to people who see assets or finance; custodians see their
// own equipment without values.
func redact(p *authz.Principal, a *Asset) {
	if !p.Can(authz.AssetsView) && !p.Can(authz.ReportsView) {
		a.PurchaseValueCents = nil
	}
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	status, category, q, due := web.QString(r, "status"), web.QString(r, "category"), web.QString(r, "q"), web.QString(r, "attention")
	custodian, err := web.QUUID(r, "custodian_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Asset], error) {
		if status == "" {
			status = "in_use"
		}
		rows, err := database.Collect[Asset](tx.Query(ctx, assetSelect+`
			WHERE ($2 OR e.user_id = $3)
			  AND ($4 = 'all' OR ($4 = 'in_use' AND a.status IN ('planned','active','in_maintenance')) OR a.status = $4)
			  AND ($5 = '' OR a.category = $5)
			  AND ($6 = '' OR a.tag ILIKE '%' || $6 || '%' OR a.name ILIKE '%' || $6 || '%' OR a.serial_number ILIKE '%' || $6 || '%' OR a.location ILIKE '%' || $6 || '%')
			  AND ($7::uuid IS NULL OR a.custodian_id = $7)
			  AND ($8 = '' OR ($8 = 'maintenance' AND a.status IN ('active','in_maintenance') AND a.next_maintenance_date <= $1::date)
			       OR ($8 = 'warranty' AND a.status = 'active' AND a.warranty_expires BETWEEN $1::date AND $1::date + 60)
			       OR ($8 = 'unassigned' AND a.custodian_id IS NULL AND a.status = 'active'))
			ORDER BY a.tag LIMIT 1000`, web.Today(), p.Can(authz.AssetsView), p.UserID, status, category, q, custodian, due))
		for i := range rows {
			redact(p, &rows[i])
		}
		return httpx.List[Asset]{Data: rows}, err
	})
}

type Maintenance struct {
	ID           uuid.UUID  `json:"id" db:"id"`
	Kind         string     `json:"kind" db:"kind"`
	PerformedOn  web.Date   `json:"performed_on" db:"performed_on"`
	Description  string     `json:"description" db:"description"`
	CostCents    *int64     `json:"cost_cents" db:"cost_cents"`
	SupplierID   *uuid.UUID `json:"supplier_id" db:"supplier_id"`
	SupplierName *string    `json:"supplier_name" db:"supplier_name"`
	BillID       *uuid.UUID `json:"bill_id" db:"bill_id"`
	BillNumber   *string    `json:"bill_number" db:"bill_number"`
	CreatedBy    string     `json:"created_by_name" db:"created_by_name"`
	CreatedAt    time.Time  `json:"created_at" db:"created_at"`
}

// FixedAssetLink is what the register shows of the accounting record: enough to know it is
// capitalised and to open it in Finance. Figures appear only for finance roles.
type FixedAssetLink struct {
	ID              uuid.UUID `json:"id" db:"id"`
	Name            string    `json:"name" db:"name"`
	Status          string    `json:"status" db:"status"`
	CostCents       *int64    `json:"cost_cents" db:"cost_cents"`
	AcquisitionDate web.Date  `json:"acquisition_date" db:"acquisition_date"`
}

type AssetDetail struct {
	Asset
	Maintenance []Maintenance   `json:"maintenance"`
	FixedAsset  *FixedAssetLink `json:"fixed_asset"`
	CanManage   bool            `json:"can_manage"`
}

func load(ctx context.Context, tx pgx.Tx, p *authz.Principal, id uuid.UUID) (AssetDetail, error) {
	a, err := database.One[Asset](tx.Query(ctx, assetSelect+` WHERE a.id = $2`, web.Today(), id))
	if database.NotFound(err) {
		return AssetDetail{}, httpx.NotFound("asset")
	}
	if err != nil {
		return AssetDetail{}, err
	}
	if !p.Can(authz.AssetsView) && (a.CustodianUserID == nil || *a.CustodianUserID != p.UserID) {
		return AssetDetail{}, httpx.NotFound("asset")
	}
	redact(p, &a)
	d := AssetDetail{Asset: a, CanManage: p.Can(authz.AssetsManage)}
	if d.Maintenance, err = database.Collect[Maintenance](tx.Query(ctx, `
		SELECT m.id, m.kind, m.performed_on, m.description, m.cost_cents, m.supplier_id, s.name AS supplier_name, m.bill_id, b.number AS bill_number,
		       u.full_name AS created_by_name, m.created_at
		FROM maintenance_records m LEFT JOIN suppliers s ON s.id = m.supplier_id LEFT JOIN bills b ON b.id = m.bill_id JOIN users u ON u.id = m.created_by
		WHERE m.asset_id = $1 ORDER BY m.performed_on DESC, m.created_at DESC`, id)); err != nil {
		return d, err
	}
	if !p.Can(authz.AssetsView) {
		for i := range d.Maintenance {
			d.Maintenance[i].CostCents = nil
		}
	}
	if a.FixedAssetID != nil {
		fa, err := database.One[FixedAssetLink](tx.Query(ctx, `SELECT id, name, status, cost_cents, acquisition_date FROM assets WHERE id = $1`, *a.FixedAssetID))
		if err != nil {
			return d, err
		}
		if !p.Can(authz.ReportsView) {
			fa.CostCents = nil
		}
		d.FixedAsset = &fa
	}
	return d, nil
}

func (h *Handler) get(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (AssetDetail, error) {
		return load(ctx, tx, p, id)
	})
}

type AssetInput struct {
	Tag                     *string    `json:"tag"`
	Name                    *string    `json:"name"`
	Category                *string    `json:"category"`
	SerialNumber            *string    `json:"serial_number"`
	Status                  *string    `json:"status"`
	Condition               *string    `json:"condition"`
	Location                *string    `json:"location"`
	CustodianID             *uuid.UUID `json:"custodian_id"`
	ClearCustodian          bool       `json:"clear_custodian"`
	SupplierID              *uuid.UUID `json:"supplier_id"`
	PurchaseDate            *web.Date  `json:"purchase_date"`
	PurchaseValueCents      *int64     `json:"purchase_value_cents"`
	WarrantyExpires         *web.Date  `json:"warranty_expires"`
	MaintenanceIntervalDays *int       `json:"maintenance_interval_days"`
	NextMaintenanceDate     *web.Date  `json:"next_maintenance_date"`
	FixedAssetID            *uuid.UUID `json:"fixed_asset_id"`
	Notes                   *string    `json:"notes"`
}

func (in AssetInput) check(create bool) error {
	v := validate.V{}
	if create {
		if in.Name == nil || strings.TrimSpace(*in.Name) == "" {
			v.Add("name", "is required")
		}
		if in.Category == nil || strings.TrimSpace(*in.Category) == "" {
			v.Add("category", "is required")
		}
	} else {
		if in.Name != nil && strings.TrimSpace(*in.Name) == "" {
			v.Add("name", "cannot be empty")
		}
		if in.Tag != nil && strings.TrimSpace(*in.Tag) == "" {
			v.Add("tag", "cannot be empty")
		}
	}
	if in.Status != nil {
		v.OneOf("status", *in.Status, statuses...)
	}
	if in.Condition != nil {
		v.OneOf("condition", *in.Condition, conditions...)
	}
	if in.PurchaseValueCents != nil && *in.PurchaseValueCents < 0 {
		v.Add("purchase_value_cents", "cannot be negative")
	}
	if in.MaintenanceIntervalDays != nil && (*in.MaintenanceIntervalDays < 1 || *in.MaintenanceIntervalDays > 3650) {
		v.Add("maintenance_interval_days", "must be 1 to 3650")
	}
	if f := v.Result(); f != nil {
		return httpx.Invalid(f)
	}
	return nil
}

func dbError(err error) error {
	pe, ok := database.PgError(err)
	if !ok {
		return err
	}
	c := pe.ConstraintName
	switch {
	case pe.Code == "23505" && strings.Contains(c, "tag"):
		return httpx.Invalid(map[string]string{"tag": "is already used by another asset"})
	case pe.Code == "23505" && strings.Contains(c, "fixed_asset"):
		return httpx.Invalid(map[string]string{"fixed_asset_id": "is already linked to another register entry"})
	case pe.Code == "23503" && strings.Contains(c, "custodian"):
		return httpx.Invalid(map[string]string{"custodian_id": "is not an employee of this business"})
	case pe.Code == "23503" && strings.Contains(c, "supplier"):
		return httpx.Invalid(map[string]string{"supplier_id": "is not a supplier of this business"})
	case pe.Code == "23503" && strings.Contains(c, "fixed_asset"):
		return httpx.Invalid(map[string]string{"fixed_asset_id": "is not a fixed asset of this business"})
	}
	return err
}

func (h *Handler) create(w http.ResponseWriter, r *http.Request) {
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in AssetInput) (AssetDetail, error) {
		if err := in.check(true); err != nil {
			return AssetDetail{}, err
		}
		tag := deref(in.Tag)
		if tag == "" {
			n, _, err := numbering.Next(ctx, tx, p.BusinessID, "AST")
			if err != nil {
				return AssetDetail{}, err
			}
			tag = n
		}
		status := "active"
		if in.Status != nil {
			status = *in.Status
		}
		next := in.NextMaintenanceDate
		if next == nil && in.MaintenanceIntervalDays != nil {
			base := web.Today()
			if in.PurchaseDate != nil && !in.PurchaseDate.IsZero() {
				base = in.PurchaseDate.Time
			}
			next = web.Ptr(web.D(base.AddDate(0, 0, *in.MaintenanceIntervalDays)))
		}
		var id uuid.UUID
		err := tx.QueryRow(ctx, `INSERT INTO asset_register (business_id, tag, name, category, serial_number, status, condition, location, custodian_id,
			supplier_id, purchase_date, purchase_value_cents, warranty_expires, maintenance_interval_days, next_maintenance_date, fixed_asset_id, notes, created_by)
			VALUES ($1,$2,$3,$4,nullif($5,''),$6,$7,nullif($8,''),$9,$10,$11,$12,$13,$14,$15,$16,nullif($17,''),$18) RETURNING id`,
			p.BusinessID, tag, strings.TrimSpace(*in.Name), strings.TrimSpace(*in.Category), deref(in.SerialNumber), status, in.Condition, deref(in.Location),
			in.CustodianID, in.SupplierID, in.PurchaseDate, in.PurchaseValueCents, in.WarrantyExpires, in.MaintenanceIntervalDays, next, in.FixedAssetID,
			deref(in.Notes), p.UserID).Scan(&id)
		if err != nil {
			return AssetDetail{}, dbError(err)
		}
		d, err := load(ctx, tx, p, id)
		if err != nil {
			return d, err
		}
		return d, audit.Record(ctx, tx, "asset_register.create", "asset", id.String(), nil, d.Asset)
	})
}

func (h *Handler) update(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in AssetInput) (AssetDetail, error) {
		before, err := load(ctx, tx, p, id)
		if err != nil {
			return before, err
		}
		if err := in.check(false); err != nil {
			return before, err
		}
		_, err = tx.Exec(ctx, `UPDATE asset_register SET tag = coalesce($2, tag), name = coalesce($3, name), category = coalesce($4, category),
			serial_number = coalesce($5, serial_number), status = coalesce($6, status), condition = coalesce($7, condition), location = coalesce($8, location),
			custodian_id = CASE WHEN $18 THEN NULL ELSE coalesce($9, custodian_id) END, supplier_id = coalesce($10, supplier_id),
			purchase_date = coalesce($11, purchase_date), purchase_value_cents = coalesce($12, purchase_value_cents), warranty_expires = coalesce($13, warranty_expires),
			maintenance_interval_days = coalesce($14, maintenance_interval_days), next_maintenance_date = coalesce($15, next_maintenance_date),
			fixed_asset_id = coalesce($16, fixed_asset_id), notes = coalesce($17, notes) WHERE id = $1`,
			id, trimPtr(in.Tag), trimPtr(in.Name), trimPtr(in.Category), in.SerialNumber, in.Status, in.Condition, in.Location, in.CustodianID, in.SupplierID,
			in.PurchaseDate, in.PurchaseValueCents, in.WarrantyExpires, in.MaintenanceIntervalDays, in.NextMaintenanceDate, in.FixedAssetID, in.Notes, in.ClearCustodian)
		if err != nil {
			return before, dbError(err)
		}
		after, err := load(ctx, tx, p, id)
		if err != nil {
			return after, err
		}
		action := "asset_register.update"
		if before.CustodianID != after.CustodianID && (before.CustodianID == nil || after.CustodianID == nil || *before.CustodianID != *after.CustodianID) {
			action = "asset_register.custody"
		}
		return after, audit.Record(ctx, tx, action, "asset", id.String(), before.Asset, after.Asset)
	})
}

type MaintenanceInput struct {
	Kind        string     `json:"kind"`
	PerformedOn web.Date   `json:"performed_on"`
	Description string     `json:"description"`
	CostCents   *int64     `json:"cost_cents"`
	SupplierID  *uuid.UUID `json:"supplier_id"`
	BillID      *uuid.UUID `json:"bill_id"`
	Condition   *string    `json:"condition"`
}

// addMaintenance records work done on an asset and moves the next due date on by the interval.
// A cost recorded here is for the asset's history only; the supplier bill is what reaches the
// books, and bill_id links the two.
func (h *Handler) addMaintenance(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in MaintenanceInput) (AssetDetail, error) {
		d, err := load(ctx, tx, p, id)
		if err != nil {
			return d, err
		}
		v := validate.V{}
		v.OneOf("kind", in.Kind, "service", "repair", "inspection", "calibration", "other")
		v.Required("description", strings.TrimSpace(in.Description))
		if in.PerformedOn.IsZero() {
			v.Add("performed_on", "is required")
		} else if in.PerformedOn.After(web.Today()) {
			v.Add("performed_on", "cannot be in the future")
		}
		if in.CostCents != nil && *in.CostCents < 0 {
			v.Add("cost_cents", "cannot be negative")
		}
		if in.Condition != nil {
			v.OneOf("condition", *in.Condition, conditions...)
		}
		if f := v.Result(); f != nil {
			return d, httpx.Invalid(f)
		}
		if _, err := tx.Exec(ctx, `INSERT INTO maintenance_records (business_id, asset_id, kind, performed_on, description, cost_cents, supplier_id, bill_id, created_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, p.BusinessID, id, in.Kind, in.PerformedOn, strings.TrimSpace(in.Description), in.CostCents,
			in.SupplierID, in.BillID, p.UserID); err != nil {
			if pe, ok := database.PgError(err); ok && pe.Code == "23503" {
				if strings.Contains(pe.ConstraintName, "bill") {
					return d, httpx.Invalid(map[string]string{"bill_id": "is not a bill of this business"})
				}
				return d, httpx.Invalid(map[string]string{"supplier_id": "is not a supplier of this business"})
			}
			return d, err
		}
		if _, err := tx.Exec(ctx, `UPDATE asset_register SET
			next_maintenance_date = CASE WHEN maintenance_interval_days IS NOT NULL AND $2::date >= coalesce(next_maintenance_date, $2::date) - maintenance_interval_days
			                             THEN $2::date + maintenance_interval_days ELSE next_maintenance_date END,
			condition = coalesce($3, condition),
			status = CASE WHEN status = 'in_maintenance' THEN 'active' ELSE status END
			WHERE id = $1`, id, in.PerformedOn, in.Condition); err != nil {
			return d, err
		}
		after, err := load(ctx, tx, p, id)
		if err != nil {
			return after, err
		}
		return after, audit.Record(ctx, tx, "asset_register.maintenance", "asset", id.String(), nil, in)
	})
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return strings.TrimSpace(*s)
}

func trimPtr(s *string) *string {
	if s == nil {
		return nil
	}
	t := strings.TrimSpace(*s)
	return &t
}
