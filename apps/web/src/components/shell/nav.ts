import {
  Banknote, BarChart3, Building2, ClipboardCheck, FileText, Gauge, Landmark, LineChart, Receipt, Settings,
  ShoppingCart, Truck, Workflow, type LucideIcon,
} from "lucide-react";

export type NavItem = { href: string; label: string; icon: LucideIcon; perm: string };

/** The thirteen primary areas, in the order the specification sets. */
export const nav: NavItem[] = [
  { href: "", label: "Overview", icon: Gauge, perm: "dashboard.view" },
  { href: "/finances", label: "Finances", icon: Landmark, perm: "reports.view" },
  { href: "/transactions", label: "Transactions", icon: Workflow, perm: "ledger.view" },
  { href: "/banking", label: "Banking", icon: Banknote, perm: "banking.view" },
  { href: "/invoices", label: "Invoices", icon: FileText, perm: "sales.view" },
  { href: "/expenses", label: "Expenses", icon: Receipt, perm: "purchases.view" },
  { href: "/operations", label: "Operations", icon: Building2, perm: "operations.view" },
  { href: "/procurement", label: "Procurement", icon: ShoppingCart, perm: "procurement.view" },
  { href: "/suppliers", label: "Suppliers", icon: Truck, perm: "purchases.view" },
  { href: "/forecasting", label: "Forecasting", icon: LineChart, perm: "forecasts.view" },
  { href: "/reports", label: "Reports", icon: BarChart3, perm: "reports.view" },
  { href: "/readiness", label: "Financial Readiness", icon: ClipboardCheck, perm: "readiness.view" },
  { href: "/settings", label: "Settings", icon: Settings, perm: "dashboard.view" },
];
