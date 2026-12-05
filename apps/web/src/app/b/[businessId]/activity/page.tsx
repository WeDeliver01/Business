"use client";
import Link from "next/link";
import { PageHeader } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api } from "@/lib/api/client";
import { recordLabel, recordPath } from "@/lib/documents";
import { useBiz } from "@/lib/hooks/business";

const when = new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default function ActivityPage() {
  const { businessID, path } = useBiz();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/activity", { params: { path, query: { limit: 100 } } });
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader eyebrow="Business" title="Recent activity" description="What changed across the records you may see, newest first. The full audit log is in Settings." />
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty title="Nothing yet" /> : (
          <ul>
            {rows.map((e) => {
              const to = e.entity_id ? recordPath[e.entity_type]?.(e.entity_id) : undefined;
              return (
                <li key={e.id} className="flex items-start gap-3 border-b px-5 py-3 last:border-0">
                  <div className="min-w-0 flex-1 text-sm">
                    <span className="font-medium">{e.actor_name ?? "System"}</span> {e.summary}
                    {e.label && <> {to ? <Link className="font-medium hover:underline" href={`/b/${businessID}${to}`}>{e.label}</Link> : <span className="font-medium">{e.label}</span>}</>}
                    <span className="ml-2 text-xs text-muted-foreground">{recordLabel[e.entity_type] ?? e.entity_type}</span>
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground tabular">{when.format(new Date(e.at))}</span>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </>
  );
}
