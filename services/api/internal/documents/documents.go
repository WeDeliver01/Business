// Package documents is the financial document repository: statements, invoices, receipts,
// contracts, tax and registration papers. Files are content-addressed (SHA-256) and soft
// deleted, so the record of what was held survives.
package documents

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"mime"
	"net/http"
	"path/filepath"
	"sort"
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

var Categories = []string{"bank_statement", "invoice", "bill", "receipt", "quote", "contract", "tax", "registration",
	"financial_statement", "management_accounts", "asset_register", "employee", "project", "purchase_order", "warranty", "other"}

var allowedTypes = map[string]string{
	".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
	".csv": "text/csv", ".txt": "text/plain", ".ofx": "application/x-ofx",
	".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
	".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}

// linkTypes are the records a document can be attached to. "asset" is the fixed-asset accounting
// record; "asset_register" is the operational register entry.
var linkTypes = map[string]string{"bill": "bills", "invoice": "invoices", "transaction": "transactions", "payment": "payments",
	"purchase_order": "purchase_orders", "supplier_quote": "supplier_quotes", "asset": "assets", "bank_import": "bank_imports",
	"supplier": "suppliers", "customer": "customers", "lead": "leads", "task": "tasks", "project": "projects", "employee": "employees",
	"asset_register": "asset_register", "workflow_run": "workflow_runs", "purchase_request": "purchase_requests"}

// LinkTypes lists the record types a document can be linked to.
func LinkTypes() []string {
	out := make([]string, 0, len(linkTypes))
	for k := range linkTypes {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

type Service struct {
	store    Storage
	maxBytes int64
}

func NewService(store Storage, maxBytes int64) *Service {
	return &Service{store: store, maxBytes: maxBytes}
}

type Document struct {
	ID          uuid.UUID  `json:"id" db:"id"`
	Category    string     `json:"category" db:"category"`
	Filename    string     `json:"filename" db:"filename"`
	ContentType string     `json:"content_type" db:"content_type"`
	SizeBytes   int64      `json:"size_bytes" db:"size_bytes"`
	SHA256      string     `json:"sha256" db:"sha256"`
	LinkedType  *string    `json:"linked_type" db:"linked_type"`
	LinkedID    *uuid.UUID `json:"linked_id" db:"linked_id"`
	PeriodEnd   *web.Date  `json:"period_end" db:"period_end"`
	UploadedBy  string     `json:"uploaded_by" db:"uploaded_by"`
	CreatedAt   time.Time  `json:"created_at" db:"created_at"`
	StorageKey  string     `json:"-" db:"storage_key"`
	// Links are every record the document is attached to; LinkedType and LinkedID keep the
	// record it was first uploaded against.
	Links []Link `json:"links" db:"links"`
}

type Link struct {
	EntityType string    `json:"entity_type"`
	EntityID   uuid.UUID `json:"entity_id"`
}

const docSelect = `SELECT d.id, d.category, d.filename, d.content_type, d.size_bytes, d.sha256, d.linked_type, d.linked_id, d.period_end,
	u.full_name AS uploaded_by, d.created_at, d.storage_key,
	coalesce((SELECT jsonb_agg(jsonb_build_object('entity_type', l.entity_type, 'entity_id', l.entity_id) ORDER BY l.created_at)
	          FROM document_links l WHERE l.document_id = d.id), '[]'::jsonb) AS links
	FROM documents d JOIN users u ON u.id = d.uploaded_by`

type StoreInput struct {
	Filename   string
	Data       []byte
	Category   string
	LinkedType string
	LinkedID   *uuid.UUID
	PeriodEnd  *web.Date
}

// Store saves bytes and their record. The object is written before the row; if the
// transaction later rolls back the orphan object is harmless and swept by key prefix.
func (s *Service) Store(ctx context.Context, tx pgx.Tx, p *authz.Principal, in StoreInput) (*Document, error) {
	name := filepath.Base(strings.ReplaceAll(in.Filename, "\\", "/"))
	ext := strings.ToLower(filepath.Ext(name))
	ct, ok := allowedTypes[ext]
	if !ok {
		return nil, httpx.Unprocessable("file_type", "files of type %q are not accepted; upload PDF, images, CSV, OFX, XLSX or DOCX", ext)
	}
	if int64(len(in.Data)) > s.maxBytes {
		return nil, httpx.Unprocessable("file_too_large", "files may be at most %d MB", s.maxBytes>>20)
	}
	if len(in.Data) == 0 {
		return nil, httpx.Unprocessable("empty_file", "the file is empty")
	}
	if !validCategory(in.Category) {
		return nil, httpx.Invalid(map[string]string{"category": "is not a recognised category"})
	}
	var linkedType *string
	if in.LinkedType != "" {
		if in.LinkedID == nil {
			return nil, httpx.Invalid(map[string]string{"linked_type": "unknown link or missing linked_id"})
		}
		if err := checkLink(ctx, tx, in.LinkedType, *in.LinkedID); err != nil {
			return nil, err
		}
		linkedType = &in.LinkedType
	}
	sum := sha256.Sum256(in.Data)
	id := uuid.New()
	key := p.BusinessID.String() + "/" + id.String() + ext
	if err := s.store.Put(ctx, key, in.Data, ct); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO documents (id, business_id, category, filename, content_type, size_bytes, sha256, storage_key,
		linked_type, linked_id, period_end, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
		id, p.BusinessID, in.Category, name, ct, len(in.Data), hex.EncodeToString(sum[:]), key, linkedType, in.LinkedID, in.PeriodEnd, p.UserID); err != nil {
		return nil, err
	}
	if linkedType != nil {
		if _, err := tx.Exec(ctx, `INSERT INTO document_links (business_id, document_id, entity_type, entity_id, created_by) VALUES ($1,$2,$3,$4,$5)`,
			p.BusinessID, id, *linkedType, *in.LinkedID, p.UserID); err != nil {
			return nil, err
		}
	}
	if err := audit.Record(ctx, tx, "document.upload", "document", id.String(), nil, map[string]any{"filename": name, "category": in.Category, "sha256": hex.EncodeToString(sum[:])}); err != nil {
		return nil, err
	}
	d, err := database.One[Document](tx.Query(ctx, docSelect+` WHERE d.id = $1`, id))
	return &d, err
}

// checkLink confirms the record exists in this business (row-level security scopes the lookup).
func checkLink(ctx context.Context, tx pgx.Tx, entityType string, id uuid.UUID) error {
	table, ok := linkTypes[entityType]
	if !ok {
		return httpx.Invalid(map[string]string{"entity_type": "must be one of " + strings.Join(LinkTypes(), ", ")})
	}
	var exists bool
	if err := tx.QueryRow(ctx, fmt.Sprintf(`SELECT EXISTS (SELECT 1 FROM %s WHERE id = $1)`, table), id).Scan(&exists); err != nil {
		return err
	}
	if !exists {
		return httpx.Invalid(map[string]string{"linked_id": "the linked record does not exist"})
	}
	return nil
}

func validCategory(c string) bool {
	for _, x := range Categories {
		if x == c {
			return true
		}
	}
	return false
}

type Handler struct {
	db  *database.DB
	svc *Service
}

func NewHandler(db *database.DB, s *Service) *Handler { return &Handler{db: db, svc: s} }

func (h *Handler) Routes(r chi.Router) {
	r.With(authz.Require(authz.DocumentsView)).Get("/documents", h.list)
	r.With(authz.Require(authz.DocumentsManage)).Post("/documents", h.upload)
	r.With(authz.Require(authz.DocumentsView)).Get("/documents/{id}/download", h.download)
	r.With(authz.Require(authz.DocumentsManage)).Delete("/documents/{id}", h.remove)
	r.With(authz.Require(authz.DocumentsManage)).Post("/documents/{id}/links", h.link)
	r.With(authz.Require(authz.DocumentsManage)).Post("/documents/{id}/unlink", h.unlink)
}

// LinkInput attaches an existing document to another record, without copying the file.
type LinkInput struct {
	EntityType string    `json:"entity_type"`
	EntityID   uuid.UUID `json:"entity_id"`
}

func (h *Handler) link(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in LinkInput) (Document, error) {
		d, err := database.One[Document](tx.Query(ctx, docSelect+` WHERE d.id = $1 AND d.deleted_at IS NULL`, id))
		if database.NotFound(err) {
			return d, httpx.NotFound("document")
		}
		if err != nil {
			return d, err
		}
		if err := checkLink(ctx, tx, in.EntityType, in.EntityID); err != nil {
			return d, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO document_links (business_id, document_id, entity_type, entity_id, created_by) VALUES ($1,$2,$3,$4,$5)
			ON CONFLICT DO NOTHING`, p.BusinessID, id, in.EntityType, in.EntityID, p.UserID); err != nil {
			return d, err
		}
		if err := audit.Record(ctx, tx, "document.link", "document", id.String(), nil, in); err != nil {
			return d, err
		}
		return database.One[Document](tx.Query(ctx, docSelect+` WHERE d.id = $1`, id))
	})
}

func (h *Handler) unlink(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Body(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal, in LinkInput) (Document, error) {
		tag, err := tx.Exec(ctx, `DELETE FROM document_links WHERE document_id = $1 AND entity_type = $2 AND entity_id = $3`, id, in.EntityType, in.EntityID)
		if err != nil {
			return Document{}, err
		}
		if tag.RowsAffected() == 0 {
			return Document{}, httpx.NotFound("link")
		}
		if err := audit.Record(ctx, tx, "document.unlink", "document", id.String(), in, nil); err != nil {
			return Document{}, err
		}
		return database.One[Document](tx.Query(ctx, docSelect+` WHERE d.id = $1`, id))
	})
}

func (h *Handler) list(w http.ResponseWriter, r *http.Request) {
	cat, lt := web.QString(r, "category"), web.QString(r, "linked_type")
	lid, err := web.QUUID(r, "linked_id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, 200, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (httpx.List[Document], error) {
		rows, err := database.Collect[Document](tx.Query(ctx, docSelect+`
			WHERE d.deleted_at IS NULL AND ($1 = '' OR d.category = $1)
			  AND ($2 = '' AND $3::uuid IS NULL OR EXISTS (SELECT 1 FROM document_links l WHERE l.document_id = d.id
			       AND ($2 = '' OR l.entity_type = $2) AND ($3::uuid IS NULL OR l.entity_id = $3)))
			ORDER BY d.created_at DESC LIMIT 500`, cat, lt, lid))
		return httpx.List[Document]{Data: rows}, err
	})
}

// ReadUpload reads one multipart file field within the size limit.
func ReadUpload(r *http.Request, field string, max int64) (string, []byte, error) {
	r.Body = http.MaxBytesReader(nil, r.Body, max+(1<<20))
	if err := r.ParseMultipartForm(max + (1 << 20)); err != nil {
		return "", nil, httpx.Unprocessable("invalid_upload", "upload a file of at most %d MB as multipart/form-data", max>>20)
	}
	f, hdr, err := r.FormFile(field)
	if err != nil {
		return "", nil, httpx.Invalid(map[string]string{field: "attach a file"})
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, max+1))
	if err != nil {
		return "", nil, err
	}
	if int64(len(data)) > max {
		return "", nil, httpx.Unprocessable("file_too_large", "files may be at most %d MB", max>>20)
	}
	return hdr.Filename, data, nil
}

func (h *Handler) upload(w http.ResponseWriter, r *http.Request) {
	name, data, err := ReadUpload(r, "file", h.svc.maxBytes)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	in := StoreInput{Filename: name, Data: data, Category: r.FormValue("category"), LinkedType: r.FormValue("linked_type")}
	if v := r.FormValue("linked_id"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			httpx.Fail(w, r, httpx.Invalid(map[string]string{"linked_id": "must be an id"}))
			return
		}
		in.LinkedID = &id
	}
	if v := r.FormValue("period_end"); v != "" {
		t, err := time.Parse(time.DateOnly, v)
		if err != nil {
			httpx.Fail(w, r, httpx.Invalid(map[string]string{"period_end": "must be YYYY-MM-DD"}))
			return
		}
		d := web.D(t)
		in.PeriodEnd = &d
	}
	if in.Category == "" {
		in.Category = "other"
	}
	web.Tx(h.db, w, r, 201, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (*Document, error) {
		return h.svc.Store(ctx, tx, p, in)
	})
}

func (h *Handler) download(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	p := authz.From(r.Context())
	var d Document
	err = h.db.Tx(r.Context(), p.Scope(), func(tx pgx.Tx) error {
		var err error
		d, err = database.One[Document](tx.Query(r.Context(), docSelect+` WHERE d.id = $1 AND d.deleted_at IS NULL`, id))
		if database.NotFound(err) {
			return httpx.NotFound("document")
		}
		if err != nil {
			return err
		}
		return audit.Record(r.Context(), tx, "document.download", "document", id.String(), nil, nil)
	})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	rc, err := h.svc.store.Get(r.Context(), d.StorageKey)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	defer rc.Close()
	w.Header().Set("Content-Type", d.ContentType)
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": d.Filename}))
	w.Header().Set("X-Content-SHA256", d.SHA256)
	_, _ = io.Copy(w, rc)
}

func (h *Handler) remove(w http.ResponseWriter, r *http.Request) {
	id, err := web.ID(r, "id")
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	web.Tx(h.db, w, r, http.StatusNoContent, func(ctx context.Context, tx pgx.Tx, p *authz.Principal) (any, error) {
		tag, err := tx.Exec(ctx, `UPDATE documents SET deleted_at = now(), deleted_by = $2 WHERE id = $1 AND deleted_at IS NULL`, id, p.UserID)
		if err == nil && tag.RowsAffected() == 0 {
			return nil, httpx.NotFound("document")
		}
		if err != nil {
			return nil, err
		}
		return nil, audit.Record(ctx, tx, "document.delete", "document", id.String(), nil, nil)
	})
}
