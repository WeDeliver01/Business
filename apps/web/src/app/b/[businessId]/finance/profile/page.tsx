"use client";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, CircleDashed, CircleMinus, Info, Save } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { drillHref } from "@/lib/drill";
import { date, money, month, pct } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

type Metric = Schemas["FinancialMetric"];

const verificationLabels: Record<string, string> = {
  unverified: "Unverified", user_supplied: "Entered by the business", document_supported: "Supported by documents",
  transaction_matched: "Matched to bank statement lines", bank_connected: "From a connected bank feed", independently_verified: "Independently verified",
};

const classTone: Record<string, "good" | "accent" | "warning" | "critical" | "neutral"> = {
  strong: "good", positive: "good", attention: "warning", pressure: "critical", concern: "critical", insufficient_data: "neutral",
};

/** Formats a metric value by its unit. bp is basis points; months_tenths is tenths of a month. */
function show(m: Metric): string {
  if (m.value === null || m.value === undefined) return "Not enough data";
  switch (m.unit) {
    case "cents": return money(m.value, { whole: true });
    case "bp": return pct(m.value);
    case "days": return `${m.value} days`;
    case "months_tenths": return `${(m.value / 10).toFixed(1)} months`;
    default: return String(m.value);
  }
}

export default function FinancialProfilePage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const health = $api.useQuery("get", "/api/v1/businesses/{businessID}/financial-health", { params: { path } });
  const summary = $api.useQuery("get", "/api/v1/businesses/{businessID}/financial-summary", { params: { path } });
  const readiness = $api.useQuery("get", "/api/v1/businesses/{businessID}/funding-readiness", { params: { path } });
  const history = $api.useQuery("get", "/api/v1/businesses/{businessID}/financial-health/assessments", { params: { path } });
  const [saving, setSaving] = useState(false);

  async function record() {
    setSaving(true);
    try {
      await fetchClient.POST("/api/v1/businesses/{businessID}/financial-health/assessments", { params: { path } });
      toast.success("Assessment recorded");
      await qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    } finally {
      setSaving(false);
    }
  }

  const h = health.data;
  return (
    <>
      <PageHeader eyebrow="Reporting" title="Financial profile"
        description="Figures calculated from your own records, each showing its period, source, method and how far it can be relied on."
        actions={can("intelligence.manage") && <Button variant="secondary" loading={saving} onClick={record}><Save /> Record this assessment</Button>} />
      <ErrorNote error={health.error ?? summary.error ?? readiness.error} className="mb-4" />
      <div className="grid gap-6">
        {!h ? <Skeleton className="h-64" /> : <HealthCard h={h} />}
        {!readiness.data ? <Skeleton className="h-64" /> : <ReadinessCard r={readiness.data} businessId={businessID} />}
        {!summary.data ? <Skeleton className="h-96" /> : (
          <>
            <QualityCard q={summary.data.data_quality} window={summary.data.window} />
            {(summary.data.groups ?? []).map((g) => <GroupCard key={g.key} group={g} businessId={businessID} />)}
            <MonthsCard months={summary.data.months ?? []} />
          </>
        )}
        {(history.data?.data ?? []).length > 0 && (
          <Card>
            <CardHeader><div><CardTitle>Recorded assessments</CardTitle><CardDescription>Each keeps the model and calculation version it was made with.</CardDescription></div></CardHeader>
            <CardContent>
              <Table>
                <THead><TR><TH>As of</TH><TH>Score</TH><TH>Result</TH><TH>Model</TH><TH>Recorded</TH></TR></THead>
                <TBody>
                  {(history.data?.data ?? []).map((a) => (
                    <TR key={a.id}>
                      <TD>{date(a.as_of)}</TD>
                      <TD className="tabular">{a.score ?? "None"}</TD>
                      <TD><Badge tone={classTone[a.classification] ?? "neutral"}>{a.classification.replaceAll("_", " ")}</Badge></TD>
                      <TD className="text-muted-foreground">v{a.model_version}, calc {a.calculation_version}</TD>
                      <TD className="text-muted-foreground">{date(a.recorded_at)} by {a.recorded_by}</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </CardContent>
          </Card>
        )}
      </div>
    </>
  );
}

function HealthCard({ h }: { h: Schemas["HealthAssessment"] }) {
  const tone = classTone[h.classification] ?? "neutral";
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Financial health indicators</CardTitle>
          <CardDescription>As of {date(h.as_of)}. Model version {h.model_version}, calculation {h.calculation_version}.</CardDescription>
        </div>
      </CardHeader>
      <CardContent className="grid gap-6 lg:grid-cols-[220px_1fr]">
        <div className="grid content-start gap-3">
          <p className="tabular text-5xl font-semibold">{h.score ?? "None"}{h.score !== null && <span className="text-lg font-normal text-muted-foreground"> / 100</span>}</p>
          <Badge tone={tone} className="justify-self-start">{h.classification_label}</Badge>
          <p className="text-sm text-muted-foreground">
            {h.score === null
              ? `Categories worth ${h.coverage}% of the weight could be assessed. At least ${h.min_coverage}% is needed for a score.`
              : `Based on categories worth ${h.coverage}% of the weight.`}
          </p>
        </div>
        <ul className="grid gap-4">
          {(h.categories ?? []).map((c) => (
            <li key={c.key}>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <p className="font-medium">{c.label} <span className="text-xs font-normal text-muted-foreground">weight {c.weight}%</span></p>
                <p className="tabular text-sm">{c.score === null ? <span className="text-muted-foreground">Not enough data</span> : `${c.score} / 100`}</p>
              </div>
              <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
                {c.score !== null && <div className={cn("h-full rounded-full", c.score >= 65 ? "bg-good-mark" : c.score >= 45 ? "bg-warning-mark" : "bg-critical-mark")} style={{ width: `${c.score}%` }} />}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">{c.evidence}</p>
              <details className="mt-1 text-xs text-muted-foreground"><summary className="cursor-pointer">How this is scored</summary><p className="mt-1">{c.rule}</p></details>
            </li>
          ))}
        </ul>
      </CardContent>
      <p className="flex gap-2 border-t px-6 py-4 text-xs text-muted-foreground"><Info className="mt-0.5 size-3.5 shrink-0" aria-hidden /> {h.disclaimer}</p>
    </Card>
  );
}

const statusIcon = { complete: CheckCircle2, partial: CircleDashed, missing: CircleMinus } as const;

function ReadinessCard({ r, businessId }: { r: Schemas["FundingReadiness"]; businessId: string }) {
  return (
    <Card>
      <CardHeader>
        <div>
          <CardTitle>Funding readiness</CardTitle>
          <CardDescription>{r.summary}</CardDescription>
        </div>
      </CardHeader>
      <CardContent>
        <ul className="divide-y">
          {(r.items ?? []).map((i) => {
            const Icon = statusIcon[i.status as keyof typeof statusIcon] ?? CircleMinus;
            return (
              <li key={i.key} className="flex gap-3 py-3">
                <Icon className={cn("mt-0.5 size-4 shrink-0", i.status === "complete" ? "text-good" : i.status === "partial" ? "text-warning" : "text-muted-foreground")} aria-label={i.status} />
                <div className="min-w-0">
                  <p className="font-medium">{i.label}</p>
                  <p className="text-sm text-muted-foreground">{i.result}</p>
                  {i.recommendation && <p className="mt-1 text-sm">{i.recommendation}{i.link && <> <Link className="font-semibold underline-offset-4 hover:underline" href={`/b/${businessId}${i.link}`}>Go there</Link></>}</p>}
                </div>
              </li>
            );
          })}
        </ul>
        <p className="mt-4 text-xs text-muted-foreground">{r.disclaimer}</p>
      </CardContent>
    </Card>
  );
}

function QualityCard({ q, window }: { q: Schemas["DataQuality"]; window: Schemas["MetricPeriod"] }) {
  return (
    <Card>
      <CardHeader><div><CardTitle>Data quality</CardTitle><CardDescription>Window {date(window.from)} to {date(window.to)}. {verificationLabels[q.verification] ?? q.verification}.</CardDescription></div></CardHeader>
      <CardContent>
        <dl className="grid gap-4 sm:grid-cols-4">
          <Stat label="Months with records">{q.active_months} of {q.window_months}</Stat>
          <Stat label="Completeness">{q.completeness_percent}%</Stat>
          <Stat label="Bank lines reconciled, 90 days">{q.reconciled_90_days_bp === null ? "None imported" : pct(q.reconciled_90_days_bp)}</Stat>
          <Stat label="Bank feed">{q.bank_feeds === "not_available" ? "Not connected (statements imported)" : q.bank_feeds}</Stat>
        </dl>
        {(q.notes ?? []).length > 0 && <ul className="mt-4 grid list-disc gap-1 pl-5 text-sm text-muted-foreground">{(q.notes ?? []).map((n) => <li key={n}>{n}</li>)}</ul>}
      </CardContent>
    </Card>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><dt className="label-caps text-[11px] text-muted-foreground">{label}</dt><dd className="tabular mt-1 font-medium">{children}</dd></div>;
}

function GroupCard({ group, businessId }: { group: Schemas["MetricGroup"]; businessId: string }) {
  return (
    <Card>
      <CardHeader><div><CardTitle>{group.label}</CardTitle></div></CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {(group.metrics ?? []).map((m) => {
          const href = drillHref(businessId, m.drill);
          return (
            <div key={m.key} className="rounded-lg border p-4">
              <p className="text-sm text-muted-foreground">{m.label}</p>
              <p className={cn("tabular mt-1 text-xl font-semibold", m.value === null && "text-base font-medium text-muted-foreground")}>
                {href && m.value !== null ? <Link href={href} className="underline-offset-4 hover:underline">{show(m)}</Link> : show(m)}
              </p>
              {m.missing && <p className="mt-1 text-xs text-muted-foreground">{m.missing}</p>}
              <p className="mt-2 text-xs text-muted-foreground">{date(m.period.from)} to {date(m.period.to)} · {verificationLabels[m.verification] ?? m.verification} · {m.completeness.percent}% complete</p>
              <details className="mt-2 text-xs">
                <summary className="cursor-pointer font-medium">Source and method</summary>
                <div className="mt-2 grid gap-1.5 text-muted-foreground">
                  <p><span className="font-medium text-foreground">Source:</span> {m.source}</p>
                  <p><span className="font-medium text-foreground">Method:</span> {m.methodology}</p>
                  {(m.assumptions ?? []).length > 0 && <ul className="list-disc pl-4">{(m.assumptions ?? []).map((a) => <li key={a}>{a}</li>)}</ul>}
                  {m.completeness.note && <p>{m.completeness.note}</p>}
                </div>
              </details>
            </div>
          );
        })}
      </CardContent>
    </Card>
  );
}

function MonthsCard({ months }: { months: Schemas["FinancialMonth"][] }) {
  if (months.length === 0) return null;
  return (
    <Card>
      <CardHeader><div><CardTitle>Month by month</CardTitle><CardDescription>Complete months in the window. Months without records are shown as such, not as zero.</CardDescription></div></CardHeader>
      <CardContent className="overflow-x-auto">
        <Table>
          <THead><TR><TH>Month</TH><TH className="text-right">Revenue</TH><TH className="text-right">Operating expenses</TH><TH className="text-right">Net profit</TH><TH className="text-right">Operating cash</TH><TH className="text-right">Net cash movement</TH></TR></THead>
          <TBody>
            {months.map((m) => (
              <TR key={m.month}>
                <TD>{month(m.month)}</TD>
                {m.has_records ? (
                  <>
                    <TD className="tabular text-right">{money(m.revenue_cents, { whole: true })}</TD>
                    <TD className="tabular text-right">{money(m.operating_expenses_cents, { whole: true })}</TD>
                    <TD className="tabular text-right">{money(m.net_profit_cents, { whole: true })}</TD>
                  </>
                ) : <TD colSpan={3} className="text-muted-foreground">No records</TD>}
                {m.has_bank_movements ? (
                  <>
                    <TD className="tabular text-right">{money(m.operating_cash_cents, { whole: true })}</TD>
                    <TD className="tabular text-right">{money(m.net_cash_movement_cents, { whole: true })}</TD>
                  </>
                ) : <TD colSpan={2} className="text-muted-foreground">No bank movements</TD>}
              </TR>
            ))}
          </TBody>
        </Table>
      </CardContent>
    </Card>
  );
}
