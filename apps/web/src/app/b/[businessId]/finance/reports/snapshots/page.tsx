"use client";
import { Archive } from "lucide-react";
import Link from "next/link";
import { reportBySnapshot } from "@/components/reports/registry";
import { PageHeader } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";

export default function SnapshotsPage() {
  const { businessID, path } = useBiz();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/reports/snapshots", { params: { path } });
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader title="Saved reports" description="Each copy is stored exactly as it was produced. Later postings do not change it." />
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty icon={Archive} title="No saved reports" body="Open a report and choose Save a copy." /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Report</TH><TH>Period</TH><TH>Saved</TH><TH>By</TH></TR></THead>
            <TBody>
              {rows.map((s) => (
                <TR key={s.id} className="relative">
                  <TD><Link className="font-medium after:absolute after:inset-0 hover:underline" href={`/b/${businessID}/finance/reports/snapshots/${s.id}`}>{reportBySnapshot[s.kind]?.title ?? s.kind}</Link></TD>
                  <TD>{s.period_start === s.period_end ? `As at ${date(s.period_end)}` : `${date(s.period_start)} to ${date(s.period_end)}`}</TD>
                  <TD>{new Date(s.generated_at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Johannesburg" })}</TD>
                  <TD className="text-muted-foreground">{s.generated_by}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
