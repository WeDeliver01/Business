"use client";
import { AlertTriangle, ArrowRight, CircleAlert, Info, Plus, Upload } from "lucide-react";
import Link from "next/link";
import { ForecastLine, RevenueExpenses } from "@/components/charts/trend-charts";
import { RankedBars } from "@/components/charts/ranked-bars";
import { formatMetric, type Metric, MetricTile } from "@/components/metric";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api, type Schemas } from "@/lib/api/client";
import { drillHref } from "@/lib/drill";
import { date, money, startOfMonth, today } from "@/lib/format";
import { useBiz, useBusiness, useCan } from "@/lib/hooks/business";
import { useBankAccounts } from "@/lib/hooks/lookups";
import { cn } from "@/lib/utils";

export default function FinanceOverviewPage() {
  const { businessID, path } = useBiz();
  const { data: biz } = useBusiness();
  const can = useCan();
  const dash = $api.useQuery("get", "/api/v1/businesses/{businessID}/dashboard", { params: { path } });
  const d = dash.data;
  const metric = (k: string) => d?.metrics?.find((m) => m.key === k);
  const cash = metric("cash");

  return (
    <>
      <PageHeader
        eyebrow={d ? `Financial management · as of ${date(d.as_of)}` : "Financial management"}
        title={`Finance${biz ? `: ${biz.trading_name || biz.legal_name}` : ""}`}
        description="Where the money is, where it is going, and what needs attention in the books. Click any figure for the transactions behind it."
        actions={
          <>
            {can("banking.manage") && <Button asChild variant="secondary"><Link href={`/b/${businessID}/finance/banking?import=1`}><Upload /> Import statement</Link></Button>}
            {can("sales.manage") && <Button asChild variant="secondary"><Link href={`/b/${businessID}/finance/invoices/new`}><Plus /> New invoice</Link></Button>}
            {can("transactions.manage") && <Button asChild><Link href={`/b/${businessID}/finance/money?new=income`}><Plus /> Record income</Link></Button>}
          </>
        }
      />
      <ErrorNote error={dash.error} className="mb-6" />
      {can("banking.view") && <StartHere businessId={businessID} />}
      {dash.isPending ? <DashboardSkeleton /> : d && (
        <div className="grid gap-6">
          <div className="grid gap-4 lg:grid-cols-3">
            {cash ? <CashHero cash={cash} runway={metric("runway")} burn={metric("monthly_burn")} businessId={businessID} /> : null}
            <div className={cn("grid gap-4 sm:grid-cols-2", cash ? "lg:col-span-2" : "lg:col-span-3 lg:grid-cols-4")}>
              {["revenue_mtd", "net_profit_ytd", "receivables", "payables"].map((k) => metric(k)).filter(Boolean)
                .map((m) => <MetricTile key={m!.key} m={m!} businessId={businessID} />)}
            </div>
          </div>

          <Alerts alerts={d.alerts ?? []} businessId={businessID} />

          {(d.months?.length ?? 0) > 0 && (
            <div className="grid gap-6 xl:grid-cols-3">
              <Card className="xl:col-span-2">
                <CardHeader><div><CardTitle>Revenue and expenses</CardTitle><CardDescription>Last 12 months. Click a month for its income statement.</CardDescription></div></CardHeader>
                <CardContent><RevenueExpenses months={d.months ?? []} businessId={businessID} /></CardContent>
              </Card>
              {can("reports.view") && <ThisMonth />}
            </div>
          )}

          <div className="grid gap-6 xl:grid-cols-3">
            {can("forecasts.view") && <ForecastCard />}
            <Card>
              <CardHeader><div><CardTitle>Position</CardTitle><CardDescription>Balances that turn into cash</CardDescription></div></CardHeader>
              <CardContent className="grid gap-1">
                {["receivables_overdue", "payables_due_7", "vat_position", "gross_margin_mtd", "net_profit_mtd", "unreconciled"].map((k) => metric(k)).filter(Boolean)
                  .map((m) => <PositionRow key={m!.key} m={m!} businessId={businessID} />)}
              </CardContent>
            </Card>
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <Card>
              <CardHeader><div><CardTitle>Largest expenses</CardTitle><CardDescription>This financial year, by account</CardDescription></div></CardHeader>
              <CardContent><RankedBars items={d.top_expenses ?? []} businessId={businessID} color="var(--color-series-2)" empty="No expenses posted yet." /></CardContent>
            </Card>
            <Card>
              <CardHeader><div><CardTitle>Top customers</CardTitle><CardDescription>This financial year, by revenue</CardDescription></div></CardHeader>
              <CardContent><RankedBars items={d.top_customers ?? []} businessId={businessID} empty="No invoiced revenue yet." /></CardContent>
            </Card>
            {can("ledger.view") && <RecentActivity />}
          </div>
        </div>
      )}
    </>
  );
}

function CashHero({ cash, runway, burn, businessId }: { cash: Metric; runway?: Metric; burn?: Metric; businessId: string }) {
  const href = drillHref(businessId, cash.drill);
  return (
    <div className="flex flex-col justify-between rounded-xl bg-m3-primary p-6 text-primary-fixed-dim shadow-ambient">
      <div>
        <p className="label-caps text-tertiary-fixed-dim">{cash.label}</p>
        <p className="mt-3 text-[40px] font-bold leading-none tracking-tight text-white xl:text-display-lg">{formatMetric(cash, true)}</p>
      </div>
      <dl className="mt-6 grid grid-cols-2 gap-4 border-t border-primary-container pt-4 text-sm">
        <div>
          <dt className="text-on-primary-container">Runway</dt>
          <dd className="mt-0.5 font-semibold text-white" title={runway?.hint}>{runway && runway.value !== null ? formatMetric(runway) : "Cash is growing"}</dd>
        </div>
        {burn && burn.value !== null && (
          <div>
            <dt className="text-on-primary-container">{burn.value < 0 ? "Monthly net inflow" : "Monthly net outflow"}</dt>
            <dd className="mt-0.5 font-semibold text-white" title={burn.hint}>{money(Math.abs(burn.value), { whole: true })}</dd>
          </div>
        )}
      </dl>
      {href && <Link href={href} aria-label={`${cash.label}: ${formatMetric(cash)}. View the transactions.`} className="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-tertiary-fixed hover:underline">Bank ledger <ArrowRight className="size-4" /></Link>}
    </div>
  );
}

const severityStyle = {
  critical: { icon: CircleAlert, cls: "border-critical-wash bg-critical-wash/40", ink: "text-critical" },
  warning: { icon: AlertTriangle, cls: "border-warning-wash bg-warning-wash/60", ink: "text-warning" },
  info: { icon: Info, cls: "border-border bg-card", ink: "text-on-tertiary-fixed-variant" },
} as const;

function Alerts({ alerts, businessId }: { alerts: Schemas["Alert"][]; businessId: string }) {
  if (alerts.length === 0) return null;
  return (
    <section aria-label="Alerts" className="grid gap-3 md:grid-cols-2">
      {alerts.map((a) => {
        const s = severityStyle[(a.severity as keyof typeof severityStyle)] ?? severityStyle.info;
        const href = drillHref(businessId, a.drill);
        return (
          <div key={a.code} className={cn("flex gap-3 rounded-xl border px-4 py-3.5", s.cls)}>
            <s.icon className={cn("mt-0.5 size-[18px] shrink-0", s.ink)} aria-hidden />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold"><span className="sr-only">{a.severity}: </span>{a.title}</p>
              <p className="text-sm text-muted-foreground">{a.body}</p>
            </div>
            {href && <Link href={href} className="self-center text-sm font-semibold whitespace-nowrap hover:underline">Review</Link>}
          </div>
        );
      })}
    </section>
  );
}

function PositionRow({ m, businessId }: { m: Metric; businessId: string }) {
  const href = drillHref(businessId, m.drill);
  const body = (
    <div className="flex items-baseline justify-between gap-4 py-2.5">
      <span className="text-sm text-muted-foreground" title={m.hint}>{m.label}</span>
      <span className="tabular text-sm font-semibold">{formatMetric(m)}</span>
    </div>
  );
  return href ? <Link href={href} className="-mx-2 rounded-md border-b border-border px-2 last:border-0 hover:bg-muted/70">{body}</Link> : <div className="border-b last:border-0">{body}</div>;
}

/** The month so far as a short income statement, every line drillable. */
function ThisMonth() {
  const { businessID, path } = useBiz();
  const to = today();
  const pl = $api.useQuery("get", "/api/v1/businesses/{businessID}/reports/profit-and-loss", { params: { path, query: { from: startOfMonth(to), to } } });
  const p = pl.data;
  const rows: { label: string; cents?: number; drill?: Schemas["Drill"] | null; strong?: boolean }[] = p ? [
    { label: "Revenue", cents: p.revenue.total_cents, drill: p.revenue.drill },
    { label: "Cost of sales", cents: -p.cost_of_sales.total_cents, drill: p.cost_of_sales.drill },
    { label: "Gross profit", cents: p.gross_profit_cents, strong: true },
    { label: "Operating expenses", cents: -p.operating_expenses.total_cents, drill: p.operating_expenses.drill },
    { label: "Operating profit", cents: p.operating_profit_cents, strong: true },
    { label: "Net profit", cents: p.net_profit_cents, strong: true },
  ] : [];
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>This month</CardTitle><CardDescription>Income statement, month to date</CardDescription></div>
        <Link href={`/b/${businessID}/finance/reports/profit-and-loss?from=${startOfMonth(to)}&to=${to}`} className="text-sm font-semibold whitespace-nowrap hover:underline">Full report</Link>
      </CardHeader>
      <CardContent>
        <ErrorNote error={pl.error} />
        {pl.isPending ? <Skeleton className="h-48" /> : (
          <dl className="grid">
            {rows.map((r) => {
              const href = drillHref(businessID, r.drill);
              const v = <dd className={cn("tabular text-sm", r.strong && "font-semibold", (r.cents ?? 0) < 0 && "text-muted-foreground")}>{money(r.cents)}</dd>;
              return (
                <div key={r.label} className={cn("flex items-baseline justify-between gap-4 py-2.5", r.strong ? "border-t border-foreground/15" : "border-t border-border first:border-0")}>
                  <dt className={cn("text-sm", r.strong ? "font-semibold" : "text-muted-foreground")}>
                    {href ? <Link href={href} className="hover:underline">{r.label}</Link> : r.label}
                  </dt>
                  {v}
                </div>
              );
            })}
            {p?.gross_margin_bp !== null && p?.gross_margin_bp !== undefined && (
              <p className="mt-2 text-xs text-muted-foreground">Gross margin {(p.gross_margin_bp / 100).toFixed(1)}%</p>
            )}
          </dl>
        )}
      </CardContent>
    </Card>
  );
}

function ForecastCard() {
  const { businessID, path } = useBiz();
  const f = $api.useQuery("get", "/api/v1/businesses/{businessID}/forecast", { params: { path, query: { horizon: 90 } } });
  return (
    <Card className="xl:col-span-2">
      <CardHeader>
        <div><CardTitle>Cash forecast</CardTitle><CardDescription>Next 90 days from confirmed invoices, bills, orders and commitments, plus run rate</CardDescription></div>
        <Link href={`/b/${businessID}/finance/forecasting`} className="text-sm font-semibold whitespace-nowrap hover:underline">Scenarios</Link>
      </CardHeader>
      <CardContent>
        <ErrorNote error={f.error} />
        {f.isPending ? <Skeleton className="h-72" /> : f.data && (
          <>
            <ForecastLine forecast={f.data} />
            <dl className="mt-4 grid grid-cols-2 gap-4 border-t pt-4 sm:grid-cols-4">
              {(f.data.checkpoints ?? []).slice(0, 3).map((c) => (
                <div key={c.days}><dt className="text-xs text-muted-foreground">In {c.days} days</dt><dd className="tabular mt-0.5 font-semibold">{money(c.closing_cents, { whole: true })}</dd></div>
              ))}
              <div>
                <dt className="text-xs text-muted-foreground">Lowest point</dt>
                <dd className={cn("tabular mt-0.5 font-semibold", f.data.lowest_cents < 0 && "text-critical")}>{money(f.data.lowest_cents, { whole: true })}<span className="ml-1 text-xs font-normal text-muted-foreground">{date(f.data.lowest_date)}</span></dd>
              </div>
            </dl>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function RecentActivity() {
  const { businessID, path } = useBiz();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/journal-entries", { params: { path, query: { limit: 7 } } });
  const entries = q.data?.data ?? [];
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>Recent activity</CardTitle><CardDescription>Latest postings to the ledger</CardDescription></div>
        <Link href={`/b/${businessID}/finance/transactions`} className="text-sm font-semibold whitespace-nowrap hover:underline">All</Link>
      </CardHeader>
      <CardContent>
        <ErrorNote error={q.error} />
        {q.isPending ? <Skeleton className="h-56" /> : entries.length === 0 ? <Empty title="Nothing posted yet" body="Invoices, bills, payments and bank transactions appear here once posted." /> : (
          <ul className="grid grid-cols-1">
            {entries.map((e) => (
              <li key={e.id} className="border-b last:border-0">
                <Link href={`/b/${businessID}/finance/transactions/${e.id}`} className="-mx-2 flex items-baseline justify-between gap-3 rounded-md px-2 py-2.5 hover:bg-muted/70">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{e.description}</span>
                    <span className="text-xs text-muted-foreground">{date(e.entry_date)} · {e.source_type.replace(/_/g, " ")}</span>
                  </span>
                  <span className="tabular shrink-0 text-sm font-semibold">{money(e.total_cents, { whole: true })}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function DashboardSkeleton() {
  return (
    <div className="grid gap-6">
      <div className="grid gap-4 lg:grid-cols-3"><Skeleton className="h-52" /><div className="grid gap-4 sm:grid-cols-2 lg:col-span-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-32" />)}</div></div>
      <Skeleton className="h-80" />
    </div>
  );
}

/** Shown until the business has an account: where to enter balances and income by hand. */
function StartHere({ businessId }: { businessId: string }) {
  const can = useCan();
  const accounts = useBankAccounts();
  if (accounts.isPending || (accounts.data?.data ?? []).length > 0) return null;
  const b = `/b/${businessId}/finance`;
  return (
    <Card className="mb-6 border-on-tertiary-fixed-variant/30">
      <CardContent className="flex flex-wrap items-center justify-between gap-4 pt-6">
        <div className="max-w-2xl">
          <p className="font-semibold">Start with where your money is</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Add your bank, savings, investment and cash accounts with today&apos;s balances, then record income as it comes in. Every figure on this page fills from what you enter.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {can("banking.manage") && <Button asChild><Link href={`${b}/money?new=account`}><Plus /> Add an account</Link></Button>}
          {can("banking.manage") && <Button asChild variant="secondary"><Link href={`${b}/banking?import=1`}><Upload /> Import a statement</Link></Button>}
        </div>
      </CardContent>
    </Card>
  );
}
