import { Activity, Banknote, BarChart3, Boxes, Briefcase, Calculator, CheckSquare, ClipboardCheck, ClipboardList, FileStack, FileText, Gauge, HandCoins, Handshake, History, Inbox, Landmark, LineChart, ListChecks, Receipt, Settings, ShoppingBag, ShoppingCart, Truck, type LucideIcon, Users, Wallet, Workflow, Wrench } from "lucide-react";

export type Workspace = "business" | "finance";
/** badge "soon" shows "Coming soon" until the funding marketplace is switched on. */
export type NavItem = { href: string; label: string; icon: LucideIcon; perms: string[]; exact?: boolean; badge?: "soon" };
export type NavGroup = { label?: string; items: NavItem[] };

/**
 * Business Management is the operational home: customers, work, people, operations and
 * purchasing. Paths are relative to /b/{id}.
 */
export const businessNav: NavGroup[] = [
  { items: [
    { href: "", label: "Overview", icon: Gauge, perms: ["dashboard.view"], exact: true },
    { href: "/approvals", label: "Approvals", icon: Inbox, perms: ["dashboard.view"] },
    { href: "/activity", label: "Recent activity", icon: History, perms: ["dashboard.view"] },
  ] },
  { label: "Customers", items: [
    { href: "/crm", label: "Pipeline and leads", icon: Handshake, perms: ["crm.view"] },
    { href: "/crm/customers", label: "Customers", icon: Users, perms: ["crm.view", "sales.view"] },
    { href: "/stores", label: "Online stores", icon: ShoppingBag, perms: ["stores.view"] },
  ] },
  { label: "Work", items: [
    { href: "/work/tasks", label: "Tasks", icon: CheckSquare, perms: ["dashboard.view"] },
    { href: "/work/projects", label: "Projects", icon: Briefcase, perms: ["dashboard.view"] },
    { href: "/checklists", label: "Checklists", icon: ListChecks, perms: ["dashboard.view"] },
  ] },
  { label: "People", items: [
    { href: "/team", label: "Team", icon: Users, perms: ["team.view"] },
    { href: "/team/leave", label: "Leave", icon: ClipboardCheck, perms: ["dashboard.view"] },
  ] },
  { label: "Operations", items: [
    { href: "/procurement", label: "Procurement", icon: ShoppingCart, perms: ["procurement.view"] },
    { href: "/suppliers", label: "Suppliers", icon: Truck, perms: ["purchases.view", "procurement.view"] },
    { href: "/inventory", label: "Inventory", icon: Boxes, perms: ["inventory.view"] },
    { href: "/assets", label: "Assets", icon: Wrench, perms: ["dashboard.view"] },
    { href: "/documents", label: "Documents", icon: FileStack, perms: ["documents.view"] },
    { href: "/insights", label: "Performance", icon: BarChart3, perms: ["dashboard.view"] },
  ] },
  { label: "Growth", items: [
    { href: "/funding", label: "Funding Opportunities", icon: HandCoins, perms: ["funding.view"], badge: "soon" },
  ] },
];

/**
 * Financial Management: the books, money in and out, and financial reporting. Paths are
 * relative to /b/{id}.
 */
export const financeNav: NavGroup[] = [
  { items: [
    { href: "/finance", label: "Finance overview", icon: Gauge, perms: ["dashboard.view"], exact: true },
  ] },
  { label: "Money in and out", items: [
    { href: "/finance/money", label: "Money and accounts", icon: Wallet, perms: ["banking.view"] },
    { href: "/finance/invoices", label: "Invoices and receipts", icon: FileText, perms: ["sales.view"] },
    { href: "/finance/expenses", label: "Bills and expenses", icon: Receipt, perms: ["purchases.view"] },
    { href: "/finance/banking", label: "Banking and reconciliation", icon: Banknote, perms: ["banking.view"] },
  ] },
  { label: "Books", items: [
    { href: "/finance/transactions", label: "Transactions", icon: Workflow, perms: ["ledger.view"] },
    { href: "/finance/accounting", label: "Accounting and VAT", icon: Landmark, perms: ["reports.view"] },
    { href: "/finance/costing", label: "Costing and fixed assets", icon: Calculator, perms: ["operations.view"] },
  ] },
  { label: "Reporting", items: [
    { href: "/finance/reports", label: "Financial reports", icon: BarChart3, perms: ["reports.view"] },
    { href: "/finance/forecasting", label: "Forecasting", icon: LineChart, perms: ["forecasts.view"] },
    { href: "/finance/profile", label: "Financial profile", icon: Activity, perms: ["intelligence.view"] },
    { href: "/finance/readiness", label: "Financial readiness", icon: ClipboardList, perms: ["readiness.view"] },
  ] },
];

export const sharedNav: NavItem[] = [
  { href: "/settings", label: "Settings", icon: Settings, perms: ["dashboard.view"] },
];

/** Permissions that open the Finance workspace. */
export const financePerms = ["ledger.view", "reports.view", "sales.view", "purchases.view", "banking.view"];

/** Which workspace a path belongs to; settings and other shared pages return null. */
export function workspaceOf(pathname: string, base: string): Workspace | null {
  const rest = pathname.slice(base.length);
  if (rest === "/finance" || rest.startsWith("/finance/")) return "finance";
  if (rest.startsWith("/settings") || rest.startsWith("/notifications")) return null;
  return "business";
}

