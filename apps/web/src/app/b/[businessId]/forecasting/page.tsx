"use client";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { ForecastLine } from "@/components/charts/trend-charts";
import { FilterBar, FilterSelect } from "@/components/data/filter-bar";
import { ForecastingNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date, money, count } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";
import { sourceHref } from "@/lib/sources";
import { cn } from "@/lib/utils";

const layerTone = { committed: "accent", run_rate: "neutral", scenario: "warning" } as const;

export default function ForecastPage() {
  const { businessID, path } = useBiz();
  const { values, set } = useFilters(["scenario_id", "horizon", "run_rate"] as const);
  const runRate = values.run_rate !== "off";
  // Without an explicit horizon a scenario runs over its own; the base forecast defaults to 90 days.
  const query = { ...(values.horizon ? { horizon: Number(values.horizon) } : {}), run_rate: runRate ? "true" : "false" };
  const scenarios = $api.useQuery("get", "/api/v1/businesses/{businessID}/forecast/scenarios", { params: { path } }).data?.data ?? [];
  const base = $api.useQuery("get", "/api/v1/businesses/{businessID}/forecast", { params: { path, query } });
  const scen = $api.useQuery("get", "/api/v1/businesses/{businessID}/forecast", { params: { path, query: { ...query, scenario_id: values.scenario_id } } }, { enabled: !!values.scenario_id });
  const f = values.scenario_id ? scen.data : base.data;
  // Compare over the same horizon so the two lines cover the same days.
  const baseSame = $api.useQuery("get", "/api/v1/businesses/{businessID}/forecast", { params: { path, query: { ...query, horizon: f?.horizon_days ?? 90 } } }, { enabled: !!values.scenario_id && !!f && !values.horizon });
  const items = f?.items ?? [];
  const opening = f?.basis.opening_cash_cents ?? 0;

  return (
    <>
      <PageHeader title="Forecasting" description="Cash, day by day: what is already invoiced, billed, ordered and committed, plus the recent run rate for business not yet invoiced. Every line below is a figure you can trace." />
      <ForecastingNav />
      <FilterBar>
        <FilterSelect label="Scenario" value={values.scenario_id} onChange={(scenario_id) => set({ scenario_id })}
          options={[{ value: "", label: "Base forecast" }, ...scenarios.map((s) => ({ value: s.id, label: s.name }))]} />
        <FilterSelect label="Horizon" value={values.horizon || String(f?.horizon_days ?? 90)} onChange={(horizon) => set({ horizon })}
          options={[30, 60, 90, 180, 365].concat(f && ![30, 60, 90, 180, 365].includes(f.horizon_days) ? [f.horizon_days] : []).map((d) => ({ value: String(d), label: `${d} days` }))} />
        <FilterSelect label="Run rate" value={runRate ? "" : "off"} onChange={(r) => set({ run_rate: r })}
          options={[{ value: "", label: "Include run rate" }, { value: "off", label: "Committed items only" }]} />
      </FilterBar>
      <ErrorNote error={base.error ?? scen.error} className="mb-4" />
      {!f ? <Skeleton className="h-96" /> : (
        <div className="grid gap-6">
          {f.first_negative_date && (
            <div role="alert" className="flex gap-3 rounded-xl border border-critical-wash bg-critical-wash/40 px-4 py-3.5 text-sm">
              <AlertTriangle className="mt-0.5 size-[18px] shrink-0 text-critical" aria-hidden />
              <p><span className="font-semibold">Cash runs out on {date(f.first_negative_date)}</span> on this forecast. The lowest point is {money(f.lowest_cents)} on {date(f.lowest_date)}.</p>
            </div>
          )}
          {!f.first_negative_date && f.first_below_threshold_date && (
            <div role="alert" className="flex gap-3 rounded-xl border bg-warning-wash/50 px-4 py-3.5 text-sm">
              <AlertTriangle className="mt-0.5 size-[18px] shrink-0 text-warning" aria-hidden />
              <p><span className="font-semibold">Cash drops below your {money(f.low_cash_threshold_cents, { whole: true })} low-cash line on {date(f.first_below_threshold_date)}.</span></p>
            </div>
          )}
          <dl className="grid grid-cols-2 gap-4 rounded-xl border bg-card p-5 shadow-ambient md:grid-cols-5">
            {([["Cash today", opening], ["Money in", f.total_in_cents], ["Money out", -f.total_out_cents], [`In ${f.horizon_days} days`, opening + f.total_in_cents - f.total_out_cents], [`Lowest, ${date(f.lowest_date)}`, f.lowest_cents]] as const).map(([k, v]) => (
              <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd className={cn("tabular mt-1 text-lg font-semibold", v < 0 && "text-critical")}>{money(v)}</dd></div>
            ))}
          </dl>
          <Card>
            <CardHeader><div><CardTitle>Projected cash</CardTitle><CardDescription>{values.scenario_id ? `${f.scenario_name} against the base forecast` : "Closing balance each day"}</CardDescription></div></CardHeader>
            <CardContent>
              {values.scenario_id && (values.horizon ? base.data : baseSame.data) ? <ForecastLine forecast={(values.horizon ? base.data : baseSame.data)!} compare={f} /> : <ForecastLine forecast={f} />}
              {(f.checkpoints ?? []).length > 0 && (
                <div className="mt-4 flex flex-wrap gap-x-8 gap-y-2 border-t pt-4 text-sm">
                  {(f.checkpoints ?? []).map((c) => <span key={c.days}><span className="text-muted-foreground">Day {c.days}:</span> <span className="tabular font-semibold">{money(c.closing_cents)}</span></span>)}
                </div>
              )}
            </CardContent>
          </Card>
          <div className="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <Card>
              <CardHeader><div><CardTitle>What makes up the forecast</CardTitle><CardDescription>{count(items.length, "item")}. Committed items come from documents; run rate is recent averages.</CardDescription></div></CardHeader>
              <div className="max-h-[32rem] overflow-y-auto">
                <Table>
                  <THead><TR className="hover:bg-transparent"><TH>Expected</TH><TH>Item</TH><TH>Basis</TH><TH numeric>Amount</TH></TR></THead>
                  <TBody>
                    {items.map((i, n) => {
                      const href = sourceHref(businessID, i.source, i.source_id);
                      return (
                        <TR key={`${i.source_id ?? i.label}-${n}`}>
                          <TD className="whitespace-nowrap">{date(i.date)}</TD>
                          <TD>
                            {href ? <Link className="hover:underline" href={href}>{i.label}</Link> : i.label}
                            {i.overdue && <Badge tone="critical" className="ml-2">overdue</Badge>}
                            {i.note && <span className="block text-xs text-muted-foreground">{i.note}</span>}
                          </TD>
                          <TD><Badge tone={layerTone[i.layer as keyof typeof layerTone] ?? "neutral"}>{i.layer.replace("_", " ")}</Badge></TD>
                          <TD numeric className={cn("font-medium", i.amount_cents > 0 && "text-good")}>{money(i.amount_cents, { sign: true })}</TD>
                        </TR>
                      );
                    })}
                  </TBody>
                </Table>
              </div>
            </Card>
            <Card>
              <CardHeader><CardTitle>How it is worked out</CardTitle></CardHeader>
              <CardContent>
                <dl className="grid gap-3 text-sm">
                  <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Opening cash (bank ledger)</dt><dd className="tabular font-medium">{money(f.basis.opening_cash_cents)}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Customers pay in, on average</dt><dd className="tabular font-medium">{count(f.basis.collection_days, "day")}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-muted-foreground">You pay suppliers in</dt><dd className="tabular font-medium">{count(f.basis.payment_days, "day")}</dd></div>
                  <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Recurring out per month</dt><dd className="tabular font-medium">{money(f.basis.recurring_out_per_month_cents)}</dd></div>
                  {f.basis.include_run_rate && <>
                    <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Run rate in, per day</dt><dd className="tabular font-medium">{money(f.basis.run_rate_in_per_day_cents)}</dd></div>
                    <div className="flex justify-between gap-3"><dt className="text-muted-foreground">Run rate out, per day</dt><dd className="tabular font-medium">{money(f.basis.run_rate_out_per_day_cents)}</dd></div>
                    <p className="text-xs text-muted-foreground">Run rate is cash in and out over the last {f.basis.trailing_days} days that no open document or commitment already explains.</p>
                  </>}
                </dl>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </>
  );
}
