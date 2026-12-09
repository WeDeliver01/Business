"use client";
import { FileText } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";

export default function LegalIndexPage() {
  const q = $api.useQuery("get", "/api/v1/legal", {});
  return (
    <>
      <PageHeader eyebrow="Legal" title="Legal documents" description="The versions in force. Each document keeps its earlier versions, so you can see exactly what you accepted." />
      {q.error ? <ErrorNote error={q.error} /> : !q.data ? <Skeleton className="h-80" /> : (
        <Card className="divide-y">
          {(q.data.documents ?? []).map((d) => (
            <Link key={d.id} href={`/legal/${d.document_type}`} className="flex items-start gap-4 p-5 hover:bg-muted/40">
              <FileText className="mt-0.5 size-5 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{d.title}</p>
                <p className="mt-0.5 text-sm text-muted-foreground">Version {d.version}, in force since {date(d.effective_at)}</p>
              </div>
            </Link>
          ))}
        </Card>
      )}
      {q.data?.information_officer && (
        <p className="mt-6 text-sm text-muted-foreground">Questions about privacy go to our Information Officer at <a className="font-semibold text-foreground underline-offset-4 hover:underline" href={`mailto:${q.data.information_officer}`}>{q.data.information_officer}</a>.</p>
      )}
    </>
  );
}
