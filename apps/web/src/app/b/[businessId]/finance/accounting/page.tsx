"use client";
import Link from "next/link";
import { FinancesNav } from "@/components/docs/navs";
import { type Metric, MetricTile } from "@/components/metric";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api } from "@/lib/api/client";
import { drillHref } from "@/lib/drill";
import { date, financialYearStart, money, month, pct, today } from "@/lib/format";
import { useBiz, useBusiness } from "@/lib/hooks/business";

const metric = (key: string, label: string, value: number, previous: number | undefined, drill: Metric["drill"], hint = ""): Metric =>
  ({ key, label, value, previous: previous ?? null, unit: "cents", drill, hint });

export default function FinancesPage() {
  const { businessID, path } = useBiz();
  const biz = useBusiness().data;
  const t = today();
  const fyStart = biz ? financialYearStart(t, biz.financial_year_end_month) : "";
  const pl = $api.useQuery("get", "/api/v1/businesses/{businessID}/reports/profit-and-loss",
    { params: { path, query: { from: fyStart, to: t, compare: "previous_year" } } }, { enabled: !!fyStart });
  const bs = $api.useQuery("get", "/api/v1/businesses/{businessID}/reports/balance-sheet", { params: { path, query: { as_of: t } } });
  const periods = $api.useQuery("get", "/api/v1/businesses/{businessID}/accounting-periods", { params: { path } });
  const p = pl.data;
  const b = bs.data;
  const lastClosed = (periods.data?.data ?? []).filter((x) => x.status === "closed").sort((x, y) => y.end_date.localeCompare(x.end_date))[0];
  const r = `/b/${businessID}/finance/reports`;
  const plDrill = { kind: "profit_and_loss", params: { from: fyStart, to: t } };

  return (
    <>
      <PageHeader title="Finances" description={fyStart ? `Financial year to date, from ${date(fyStart)}. Compared with the same months last year.` : "Financial year to date"} />
      <FinancesNav />
      <ErrorNote error={pl.error ?? bs.error} className="mb-4" />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {!p ? Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-32" />) : (
          <>
            {[
              metric("revenue", "Revenue", p.revenue.total_cents, p.comparison?.revenue.total_cents, p.revenue.drill ?? plDrill),
              metric("gross_profit", "Gross profit", p.gross_profit_cents, p.comparison?.gross_profit_cents, plDrill, p.gross_margin_bp === null ? "" : `Gross margin ${pct(p.gross_margin_bp)}`),
              metric("operating_profit", "Operating profit", p.operating_profit_cents, p.comparison?.operating_profit_cents, plDrill, "Gross profit less operating expenses"),
              metric("net_profit", "Net profit", p.net_profit_cents, p.comparison?.net_profit_cents, plDrill, p.net_margin_bp === null ? "" : `Net margin ${pct(p.net_margin_bp)}`),
            ].map((m) => <MetricTile key={m.key} m={m} businessId={businessID} />)}
          </>
        )}
      </div>
      <div className="mt-6 grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Financial position today</CardTitle></CardHeader>
          <CardContent>
            {!b ? <Skeleton className="h-48" /> : (
              <dl className="grid gap-3 text-sm">
                {([["Current assets", b.current_assets], ["Non-current assets", b.non_current_assets], ["Current liabilities", b.current_liabilities], ["Non-current liabilities", b.non_current_liabilities], ["Equity", b.equity]] as const).map(([k, s]) => (
                  <div key={k} className="flex justify-between gap-3 border-b pb-2 last:border-0">
                    <dt>{drillHref(businessID, s.drill) ? <Link className="hover:underline" href={drillHref(businessID, s.drill)!}>{k}</Link> : k}</dt>
                    <dd className="tabular font-medium">{money(s.total_cents)}</dd>
                  </div>
                ))}
                <div className="mt-2 grid grid-cols-2 gap-3 rounded-lg bg-muted/60 p-3">
                  <div><dt className="text-xs text-muted-foreground">Current ratio</dt><dd className="tabular text-lg font-semibold">{b.current_ratio_bp === null ? "-" : (b.current_ratio_bp / 10000).toFixed(2)}</dd></div>
                  <div><dt className="text-xs text-muted-foreground">Debt to equity</dt><dd className="tabular text-lg font-semibold">{b.debt_to_equity_bp === null ? "-" : (b.debt_to_equity_bp / 10000).toFixed(2)}</dd></div>
                </div>
                {!b.balanced && <p className="text-sm font-semibold text-critical">The balance sheet does not balance. This should never happen; contact support with the request ID.</p>}
                <Link href={`${r}/balance-sheet`} className="text-sm font-semibold hover:underline">Full balance sheet</Link>
              </dl>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Books</CardTitle></CardHeader>
          <CardContent className="grid gap-4 text-sm">
            <div className="flex justify-between gap-3 border-b pb-3">
              <span>Last closed month</span>
              <Link href={`/b/${businessID}/finance/accounting/periods`} className="font-medium hover:underline">{lastClosed ? month(lastClosed.start_date) : "None closed yet"}</Link>
            </div>
            <div className="flex justify-between gap-3 border-b pb-3">
              <span>Financial year ends</span>
              <span className="font-medium">{biz ? new Date(2000, biz.financial_year_end_month - 1, 1).toLocaleString("en-ZA", { month: "long" }) : "-"}</span>
            </div>
            <div className="flex justify-between gap-3 border-b pb-3">
              <span>VAT</span>
              <span className="font-medium">{biz?.vat_registered ? `Registered${biz.vat_number ? `, ${biz.vat_number}` : ""}` : "Not registered"}</span>
            </div>
            <div className="flex flex-wrap gap-x-5 gap-y-2 pt-1 font-semibold">
              {[["Trial balance", "trial-balance"], ["Cash flow", "cash-flow"], ["VAT return", "vat"], ["Aged receivables", "aged-receivables"]].map(([l, s]) => <Link key={s} href={`${r}/${s}`} className="hover:underline">{l}</Link>)}
            </div>
          </CardContent>
        </Card>
      </div>
    </>
  );
}
