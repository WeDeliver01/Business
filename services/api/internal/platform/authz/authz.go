// Package authz defines permissions, the default grants per role and the Principal carried in
// every request context. The server is the only place permissions are enforced.
package authz

import (
	"context"
	"net/http"
	"slices"

	"github.com/google/uuid"
	"github.com/wedeliver01/business-os/services/api/internal/platform/database"
	"github.com/wedeliver01/business-os/services/api/internal/platform/httpx"
)

type Permission string

const (
	DashboardView        Permission = "dashboard.view"
	LedgerView           Permission = "ledger.view"
	SalesView            Permission = "sales.view"
	PurchasesView        Permission = "purchases.view"
	BankingView          Permission = "banking.view"
	OperationsView       Permission = "operations.view"
	ProcurementView      Permission = "procurement.view"
	ForecastsView        Permission = "forecasts.view"
	ReportsView          Permission = "reports.view"
	DocumentsView        Permission = "documents.view"
	ReadinessView        Permission = "readiness.view"
	AuditView            Permission = "audit.view"
	MembersView          Permission = "members.view"
	BusinessManage       Permission = "business.manage"
	MembersManage        Permission = "members.manage"
	AccountsManage       Permission = "accounts.manage"
	JournalsPost         Permission = "journals.post"
	JournalsReverse      Permission = "journals.reverse"
	PeriodsClose         Permission = "periods.close"
	SalesManage          Permission = "sales.manage"
	PurchasesManage      Permission = "purchases.manage"
	PaymentsManage       Permission = "payments.manage"
	TransactionsManage   Permission = "transactions.manage"
	BankingManage        Permission = "banking.manage"
	ReconciliationManage Permission = "reconciliation.manage"
	OperationsManage     Permission = "operations.manage"
	ProcurementRequest   Permission = "procurement.request"
	ProcurementManage    Permission = "procurement.manage"
	ProcurementApprove   Permission = "procurement.approve"
	ForecastsManage      Permission = "forecasts.manage"
	DocumentsManage      Permission = "documents.manage"
	ReadinessManage      Permission = "readiness.manage"
	CRMView              Permission = "crm.view"
	CRMManage            Permission = "crm.manage"
	WorkView             Permission = "work.view"
	WorkManage           Permission = "work.manage"
	TeamView             Permission = "team.view"
	TeamManage           Permission = "team.manage"
	LeaveApprove         Permission = "leave.approve"
	WorkflowsManage      Permission = "workflows.manage"
	InventoryView        Permission = "inventory.view"
	InventoryManage      Permission = "inventory.manage"
	AssetsView           Permission = "assets.view"
	AssetsManage         Permission = "assets.manage"
	StoresView           Permission = "stores.view"
	StoresManage         Permission = "stores.manage"
	IntelligenceView     Permission = "intelligence.view"
	IntelligenceManage   Permission = "intelligence.manage"
	FundingView          Permission = "funding.view"
	FundingManage        Permission = "funding.manage"
	PrivacyManage        Permission = "privacy.manage"
)

// Catalog is every permission with a description, in display order.
var Catalog = []struct {
	Permission  Permission `json:"permission"`
	Group       string     `json:"group"`
	Description string     `json:"description"`
}{
	{DashboardView, "Overview", "See the dashboards"},
	{CRMView, "Customers and CRM", "See leads, the pipeline, customer relationships and interactions"},
	{CRMManage, "Customers and CRM", "Capture and convert leads, log interactions, edit customer relationships"},
	{WorkView, "Work and projects", "See every task and project (everyone sees work assigned to them)"},
	{WorkManage, "Work and projects", "Create and edit any task, project and milestone"},
	{TeamView, "Team", "See the team directory"},
	{TeamManage, "Team", "Manage employment records, teams and leave for everyone"},
	{LeaveApprove, "Team", "Approve or reject leave requests"},
	{WorkflowsManage, "Operations", "Create workflow templates and start checklists for others"},
	{InventoryView, "Products and inventory", "See stock levels and movements"},
	{InventoryManage, "Products and inventory", "Record stock receipts, issues, adjustments and stocktakes"},
	{AssetsView, "Assets", "See the asset register and maintenance history"},
	{AssetsManage, "Assets", "Register assets, assign custodians and log maintenance"},
	{StoresView, "Online stores", "See connected stores, their orders and products"},
	{StoresManage, "Online stores", "Connect, sync, configure and disconnect online stores"},
	{LedgerView, "Finances", "See the chart of accounts, journals and ledger"},
	{AccountsManage, "Finances", "Create and edit accounts, tax rates and opening balances"},
	{JournalsPost, "Finances", "Post manual journal entries"},
	{JournalsReverse, "Finances", "Reverse posted journal entries"},
	{PeriodsClose, "Finances", "Close and reopen accounting periods"},
	{SalesView, "Invoices", "See customers, invoices and receipts"},
	{SalesManage, "Invoices", "Create customers and issue or void invoices"},
	{PurchasesView, "Expenses", "See suppliers, bills and expenses"},
	{PurchasesManage, "Expenses", "Capture bills and suppliers"},
	{PaymentsManage, "Expenses", "Record payments received and made"},
	{TransactionsManage, "Expenses", "Record direct income and expenses"},
	{BankingView, "Banking", "See bank accounts and statements"},
	{BankingManage, "Banking", "Add bank accounts and import statements"},
	{ReconciliationManage, "Banking", "Reconcile bank transactions"},
	{OperationsView, "Operations", "See products, projects, jobs, assets and profitability"},
	{OperationsManage, "Operations", "Manage products, cost centres, projects, jobs, assets and commitments"},
	{ProcurementView, "Procurement", "See purchase requests, orders and receipts"},
	{ProcurementRequest, "Procurement", "Raise purchase requests"},
	{ProcurementManage, "Procurement", "Create purchase orders, quotes and goods receipts"},
	{ProcurementApprove, "Procurement", "Approve purchase requests and orders"},
	{ForecastsView, "Forecasting", "See cash-flow forecasts"},
	{ForecastsManage, "Forecasting", "Create and edit forecast scenarios"},
	{ReportsView, "Reports", "Run financial statements and reports"},
	{ReadinessView, "Financial Readiness", "See the readiness assessment"},
	{ReadinessManage, "Financial Readiness", "Run assessments and generate reporting packs"},
	{IntelligenceView, "Financial intelligence", "See the financial profile, health assessment and funding readiness"},
	{IntelligenceManage, "Financial intelligence", "Record financial health assessments"},
	{FundingView, "Funding", "See funding opportunities, the business's funding interest and sharing authorisations"},
	{FundingManage, "Funding", "Register funding interest and authorise sharing business information with a funder"},
	{DocumentsView, "Documents", "See and download documents"},
	{DocumentsManage, "Documents", "Upload and remove documents"},
	{MembersView, "Settings", "See team members"},
	{MembersManage, "Settings", "Invite members and change roles and permissions"},
	{BusinessManage, "Settings", "Edit the business profile and settings"},
	{AuditView, "Settings", "See the audit log"},
	{PrivacyManage, "Settings", "Manage the business's optional data permissions"},
}

var Roles = []string{"owner", "administrator", "manager", "finance_manager", "accountant", "sales", "operations", "procurement_manager", "employee", "viewer"}

func all() []Permission {
	out := make([]Permission, 0, len(Catalog))
	for _, c := range Catalog {
		out = append(out, c.Permission)
	}
	return out
}

var views = []Permission{DashboardView, LedgerView, SalesView, PurchasesView, BankingView, OperationsView,
	ProcurementView, ForecastsView, ReportsView, DocumentsView, ReadinessView, MembersView,
	CRMView, WorkView, TeamView, InventoryView, AssetsView, StoresView, IntelligenceView, FundingView}

// businessViews are the read permissions of the business management workspace.
var businessViews = []Permission{DashboardView, CRMView, WorkView, TeamView, InventoryView, AssetsView, DocumentsView, MembersView, StoresView}

// Defaults are the grants a new business starts with. Owners always hold everything.
func Defaults() map[string][]Permission {
	finance := append(slices.Clone(views), AuditView, AccountsManage, JournalsPost, JournalsReverse, PeriodsClose,
		SalesManage, PurchasesManage, PaymentsManage, TransactionsManage, BankingManage, ReconciliationManage,
		OperationsManage, ProcurementRequest, ProcurementManage, ProcurementApprove, ForecastsManage, DocumentsManage, ReadinessManage, StoresManage, IntelligenceManage)
	// The external accountant reviews and corrects the books but does not see people or sales work.
	accountant := []Permission{DashboardView, LedgerView, SalesView, PurchasesView, BankingView, OperationsView,
		ProcurementView, ForecastsView, ReportsView, DocumentsView, ReadinessView, MembersView, InventoryView, AssetsView, StoresView,
		AuditView, AccountsManage, JournalsPost, JournalsReverse, PeriodsClose,
		SalesManage, PurchasesManage, PaymentsManage, TransactionsManage, BankingManage, ReconciliationManage,
		ForecastsManage, DocumentsManage, ReadinessManage, IntelligenceView, IntelligenceManage}
	// Managers run the operation; finance access is granted per business, not by default.
	manager := append(slices.Clone(businessViews), CRMManage, WorkManage, TeamManage, LeaveApprove, WorkflowsManage,
		InventoryManage, AssetsManage, OperationsView, ProcurementView, ProcurementRequest, ProcurementApprove, DocumentsManage, StoresManage)
	sales := []Permission{DashboardView, CRMView, CRMManage, SalesView, TeamView, DocumentsView, DocumentsManage, MembersView, StoresView}
	operations := []Permission{DashboardView, WorkView, WorkManage, WorkflowsManage, InventoryView, InventoryManage,
		AssetsView, AssetsManage, CRMView, TeamView, OperationsView, ProcurementView, ProcurementRequest,
		DocumentsView, DocumentsManage, MembersView, StoresView}
	return map[string][]Permission{
		"owner":               all(),
		"administrator":       all(),
		"manager":             manager,
		"finance_manager":     finance,
		"accountant":          accountant,
		"sales":               sales,
		"operations":          operations,
		"procurement_manager": {DashboardView, PurchasesView, ProcurementView, OperationsView, DocumentsView, ProcurementRequest, ProcurementManage, ProcurementApprove, PurchasesManage, DocumentsManage, MembersView, InventoryView, InventoryManage, AssetsView, TeamView},
		"employee":            {DashboardView, ProcurementView, ProcurementRequest, DocumentsView, DocumentsManage, MembersView, TeamView},
		"viewer":              slices.Clone(views),
	}
}

// Principal is the authenticated caller, scoped to one business when the route has one.
type Principal struct {
	UserID      uuid.UUID
	SessionID   uuid.UUID
	Email       string
	BusinessID  uuid.UUID
	Role        string
	Permissions map[Permission]bool
	// SecondFactor is true when this session was opened with the TOTP code and two-factor is
	// still on. PlatformAdmin is true for people who run the service. The console needs both.
	SecondFactor  bool
	PlatformAdmin bool
	// Console is set only by the platform console's gate, on its own copy of the principal, once
	// it has checked PlatformAdmin and SecondFactor. It opens the console's database policies.
	Console bool
}

func (p *Principal) Scope() database.Scope {
	return database.Scope{BusinessID: p.BusinessID, UserID: p.UserID, PlatformAdmin: p.Console}
}

func (p *Principal) Can(perm Permission) bool {
	return p != nil && (p.Role == "owner" || p.Permissions[perm])
}

func (p *Principal) PermissionList() []string {
	out := []string{}
	for _, c := range Catalog {
		if p.Can(c.Permission) {
			out = append(out, string(c.Permission))
		}
	}
	return out
}

type ctxKey struct{}

func With(ctx context.Context, p *Principal) context.Context {
	return context.WithValue(ctx, ctxKey{}, p)
}

func From(ctx context.Context) *Principal {
	p, _ := ctx.Value(ctxKey{}).(*Principal)
	return p
}

// Require rejects the request unless the caller holds perm in the business in context.
func Require(perm Permission) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			p := From(r.Context())
			if p == nil {
				httpx.Fail(w, r, httpx.Unauthorized)
				return
			}
			if !p.Can(perm) {
				httpx.Fail(w, r, httpx.Forbidden("your role does not allow this (%s)", perm))
				return
			}
			next.ServeHTTP(w, r)
		})
	}
}

// Check is the in-handler form of Require, for actions that depend on the request body.
func Check(ctx context.Context, perm Permission) error {
	if !From(ctx).Can(perm) {
		return httpx.Forbidden("your role does not allow this (%s)", perm)
	}
	return nil
}
