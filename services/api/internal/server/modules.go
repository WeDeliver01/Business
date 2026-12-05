package server

import (
	"github.com/wedeliver01/business-os/services/api/internal/banking"
	"github.com/wedeliver01/business-os/services/api/internal/contacts"
	"github.com/wedeliver01/business-os/services/api/internal/costing"
	"github.com/wedeliver01/business-os/services/api/internal/documents"
	"github.com/wedeliver01/business-os/services/api/internal/expenses"
	"github.com/wedeliver01/business-os/services/api/internal/forecasting"
	"github.com/wedeliver01/business-os/services/api/internal/invoicing"
	"github.com/wedeliver01/business-os/services/api/internal/ledger"
	"github.com/wedeliver01/business-os/services/api/internal/payments"
	"github.com/wedeliver01/business-os/services/api/internal/procurement"
	"github.com/wedeliver01/business-os/services/api/internal/readiness"
	"github.com/wedeliver01/business-os/services/api/internal/reconciliation"
	"github.com/wedeliver01/business-os/services/api/internal/reports"
)

// extraModules builds the business modules beyond the ledger. Services are shared so that one
// module can post through another (reconciliation records payments and categorised lines).
func extraModules(d Deps, led *ledger.Service) ([]Module, error) {
	store, err := documents.NewStorage(d.Config)
	if err != nil {
		return nil, err
	}
	docs := documents.NewService(store, d.Config.MaxUploadBytes)
	exp := expenses.NewService(led)
	pay := payments.NewService(led)
	return []Module{
		contacts.NewHandler(d.DB),
		costing.NewHandler(d.DB, led),
		invoicing.NewHandler(d.DB, led),
		expenses.NewHandler(d.DB, exp),
		payments.NewHandler(d.DB, pay),
		documents.NewHandler(d.DB, docs),
		banking.NewHandler(d.DB, led, docs, d.Config.MaxUploadBytes),
		reconciliation.NewHandler(d.DB, led, pay, exp),
		reports.NewHandler(d.DB),
		forecasting.NewHandler(d.DB),
		procurement.NewHandler(d.DB, led, exp),
		readiness.NewHandler(d.DB),
	}, nil
}
