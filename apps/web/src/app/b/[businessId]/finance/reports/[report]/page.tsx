"use client";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Printer, Save } from "lucide-react";
import Link from "next/link";
import { notFound, useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { FilterBar, FilterDate, FilterSelect } from "@/components/data/filter-bar";
import { PeriodPicker, presets } from "@/components/reports/period";
import { reportBySlug } from "@/components/reports/registry";
import { ReportBody } from "@/components/reports/render";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { fetchClient } from "@/lib/api/client";
import { date, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useBusiness } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";

export default function ReportPage() {
  const { report } = useParams<{ report: string }>();
  const def = reportBySlug[report];
  const { businessID, path } = useBiz();
  const biz = useBusiness().data;
  const { values, set } = useFilters(["from", "to", "as_of", "compare", "dimension"] as const);
  const [saving, setSaving] = useState(false);
  if (!def) notFound();
  const fy = presets(biz?.financial_year_end_month ?? 2)[0]!;
  const from = values.from || fy.from;
  const to = values.to || today();
  const asOf = values.as_of || today();
  const dimension = values.dimension || "customer";
  const query: Record<string, string> =
    def.params === "as_of" ? { as_of: asOf } : def.params === "range" ? { from, to } : { from, to, dimension };
  if (values.compare && def.compare) query.compare = values.compare;
  const url = `/api/v1/businesses/{businessID}${def.path}`;

  // One component for nine reports: the path is chosen at runtime, so the query goes through the untyped client.
  const q = useQuery({
    queryKey: ["report", businessID, def.slug, query],
    queryFn: async () => {
      const { data } = await fetchClient.GET(url as "/api/v1/businesses/{businessID}/reports/vat", { params: { path, query } as never });
      return data as unknown;
    },
    enabled: !!biz,
  });

  async function save() {
    setSaving(true);
    try {
      const range = def!.params === "as_of" ? { from: asOf, to: asOf } : { from, to };
      await fetchClient.POST("/api/v1/businesses/{businessID}/reports/snapshots", { params: { path }, body: { kind: def!.snapshot!, ...range } });
      toast.success("Saved. Find it under Saved reports.");
    } catch (err) {
      applyApiError(err);
    } finally {
      setSaving(false);
    }
  }

  const period = def.params === "as_of" ? `As at ${date(asOf)}` : `${date(from)} to ${date(to)}`;
  return (
    <>
      <Link href={`/b/${businessID}/finance/reports`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground print:hidden"><ArrowLeft className="size-4" /> Reports</Link>
      <PageHeader title={def.title} description={`${biz?.trading_name || biz?.legal_name || ""} · ${period}`}
        actions={<div className="flex gap-2 print:hidden">
          <Button variant="ghost" onClick={() => window.print()}><Printer /> Print</Button>
          {def.snapshot && <Button variant="secondary" loading={saving} onClick={save}><Save /> Save a copy</Button>}
        </div>} />
      <div className="print:hidden">
        <FilterBar>
          {def.params === "as_of"
            ? <FilterDate label="As at" value={asOf} onChange={(as_of) => set({ as_of })} />
            : <PeriodPicker from={from} to={to} fyEndMonth={biz?.financial_year_end_month ?? 2} onChange={set} />}
          {def.params === "range_dimension" && (
            <FilterSelect label="By" value={dimension} onChange={(d) => set({ dimension: d })}
              options={[["customer", "Customer"], ["product", "Product"], ["project", "Project"], ["job", "Job"], ["cost_centre", "Cost centre"]].map(([value, label]) => ({ value: value!, label: label! }))} />
          )}
          {def.compare && (
            <FilterSelect label="Compare with" value={values.compare} onChange={(compare) => set({ compare })}
              options={[{ value: "", label: "No comparison" }, ...def.compare.map((c) => ({ value: c, label: c === "previous_year" ? "Same period last year" : "Previous period" }))]} />
          )}
        </FilterBar>
      </div>
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-[28rem]" /> : q.data ? <ReportBody slug={def.slug} data={q.data} businessId={businessID} /> : null}
    </>
  );
}
