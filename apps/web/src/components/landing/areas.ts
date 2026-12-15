import {
  Activity, BarChart3, Banknote, BadgeCheck, BookOpen, Boxes, Briefcase, Calculator, ChartLine, ClipboardList, Code, FileText, Gauge, Handshake,
  Inbox, KeyRound, Landmark, LineChart, Receipt, ShieldCheck, ShoppingBag, Store, Users, Wallet, Workflow, type LucideIcon,
} from "lucide-react";

/*
 * The one list of destinations on the landing page. The nav menus, the "Everything in the box" section and the footer
 * all read it, so every link has a target that exists. Descriptions follow the README's area tables.
 */
export type Area = { slug: string; title: string; short: string; text: string; icon: LucideIcon };

export const businessAreas: Area[] = [
  { slug: "overview", title: "Overview", icon: Activity, short: "What needs doing, and what it is worth",
    text: "What needs doing across customers, work, people and operations, your own work, and a financial snapshot. Every count opens the records behind it." },
  { slug: "approvals", title: "Approvals", icon: Inbox, short: "Orders and leave waiting on you",
    text: "One inbox for purchase orders and leave requests waiting on you." },
  { slug: "customers", title: "Customers and pipeline", icon: Handshake, short: "Leads, follow-ups, customer profiles",
    text: "Leads on a stage board, interactions with follow-up tasks, conversion to a customer without duplicates, and a relationship profile per customer." },
  { slug: "work", title: "Work", icon: ClipboardList, short: "Tasks, projects, checklists",
    text: "Tasks as a list or a board with checklists and comments, projects with milestones, members and a budget and profitability panel, and checklists from templates." },
  { slug: "people", title: "People", icon: Users, short: "Team, leave, onboarding",
    text: "A team directory, employee profiles, teams, leave requests with balances and a calendar, and onboarding checklists." },
  { slug: "operations", title: "Operations", icon: Boxes, short: "Procurement, stock, assets, documents",
    text: "Procurement, suppliers, stock quantities with reorder points and stocktakes, an asset register with maintenance, and the document library." },
  { slug: "stores", title: "Online stores", icon: Store, short: "WooCommerce, Shopify, custom stores",
    text: "Orders, best sellers and sales by day from WooCommerce, Shopify or a custom store, read every 15 minutes and recorded in the books if you choose." },
  { slug: "performance", title: "Performance", icon: BarChart3, short: "Sales, delivery, people, upkeep",
    text: "Sales, delivery, people and upkeep measures, each opening the records behind it." },
];

export const financeAreas: Area[] = [
  { slug: "finance-overview", title: "Finance overview", icon: Gauge, short: "Cash, runway, profit, VAT",
    text: "Cash, runway, revenue, profit, receivables, payables, VAT position and alerts, each opening its detail." },
  { slug: "money", title: "Money and accounts", icon: Wallet, short: "Balances and income by hand",
    text: "Enter accounts, income, transfers and balances by hand, for a business with no statements to import." },
  { slug: "invoices", title: "Invoices and receipts", icon: FileText, short: "Get paid, part payments included",
    text: "Customers' accounts, invoices, payments and part payments." },
  { slug: "bills", title: "Bills and expenses", icon: Receipt, short: "Supplier bills, direct spend",
    text: "Suppliers' bills, from scratch or from a purchase order, and direct transactions without a bill." },
  { slug: "banking", title: "Banking and reconciliation", icon: Banknote, short: "CSV import with suggested matches",
    text: "Bank accounts, CSV statement import with layout detection, and a reconciliation workbench with suggestions." },
  { slug: "transactions", title: "Transactions", icon: Workflow, short: "The general ledger",
    text: "The general ledger, filtered by account, dimension, contact and date, with manual journals and reversals." },
  { slug: "accounting", title: "Accounting and VAT", icon: Landmark, short: "Chart of accounts, periods, VAT",
    text: "Chart of accounts, balance sheet, accounting periods with close and reopen, and tax rates." },
  { slug: "costing", title: "Costing and fixed assets", icon: Calculator, short: "Projects, jobs, depreciation",
    text: "Projects, jobs, cost centres, recurring commitments, fixed assets and depreciation." },
  { slug: "reports", title: "Financial reports", icon: ChartLine, short: "Statements, VAT, ageing",
    text: "Income statement, balance sheet, cash flow, trial balance, VAT, ageing, profitability and break-even, with print and snapshots." },
  { slug: "forecasting", title: "Forecasting", icon: LineChart, short: "A daily cash forecast",
    text: "A daily cash forecast from documents and commitments, scenarios, and accuracy tracking against the bank." },
  { slug: "readiness", title: "Financial readiness", icon: BadgeCheck, short: "A 100-point score from your records",
    text: "A 100-point score from verifiable checks, its history, and a printable funding pack." },
];

/** Roles in the Solutions accordion; #role-<slug> opens that role's tab. */
export const roleLinks: { slug: string; title: string; short: string; icon: LucideIcon }[] = [
  { slug: "owners", title: "Owners", short: "Run the business, see the cash", icon: Briefcase },
  { slug: "bookkeepers", title: "Bookkeepers", short: "Import, match, move on", icon: BookOpen },
  { slug: "accountants", title: "Accountants", short: "Close the month and keep it closed", icon: BadgeCheck },
  { slug: "procurement", title: "Procurement", short: "Requests, quotes, orders, approvals", icon: Wallet },
  { slug: "online-sellers", title: "Online sellers", short: "Store sales in the books", icon: ShoppingBag },
];

export const developerLinks: { href: string; title: string; short: string; icon: LucideIcon }[] = [
  { href: "#push-api", title: "Custom store push API", short: "Send orders and products over HTTPS", icon: Code },
  { href: "#store-limits", title: "Keys and limits", short: "Bearer keys, 120 requests a minute", icon: KeyRound },
  { href: "#store-sources", title: "WooCommerce and Shopify", short: "Connect with a read-only key or token", icon: Store },
  { href: "#security", title: "Security", short: "Row-level isolation, two-factor sign-in", icon: ShieldCheck },
];

export const areaHref = (a: Area) => `#area-${a.slug}`;
export const roleHref = (slug: string) => `#role-${slug}`;
