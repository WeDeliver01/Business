"use client";
import { ArrowLeft, Printer } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { reportBySnapshot } from "@/components/reports/registry";
import { ReportBody } from "@/components/reports/render";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";

export default function SnapshotPage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/reports/snapshots/{id}", { params: { path: { ...path, id } } });
  const s = q.data;
  if (q.error) return <ErrorNote error={q.error} />;
  if (!s) return <Skeleton className="h-96" />;
  const def = reportBySnapshot[s.kind];
  return (
    <>
      <Link href={`/b/${businessID}/finance/reports/snapshots`} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground print:hidden"><ArrowLeft className="size-4" /> Saved reports</Link>
      <PageHeader title={def?.title ?? s.kind}
        description={`Saved ${new Date(s.generated_at).toLocaleString("en-ZA", { dateStyle: "long", timeStyle: "short", timeZone: "Africa/Johannesburg" })} by ${s.generated_by}. ${s.period_start === s.period_end ? `As at ${date(s.period_end)}` : `${date(s.period_start)} to ${date(s.period_end)}`}.`}
        actions={<Button variant="ghost" className="print:hidden" onClick={() => window.print()}><Printer /> Print</Button>} />
      <p className="mb-4 rounded-lg bg-accent/50 px-4 py-2.5 text-sm">A frozen copy. Links open today&apos;s ledger, which may have changed since.</p>
      {def ? <ReportBody slug={def.slug} data={s.payload} businessId={businessID} /> : <pre className="overflow-x-auto rounded-xl border bg-card p-4 text-xs">{JSON.stringify(s.payload, null, 2)}</pre>}
    </>
  );
}
