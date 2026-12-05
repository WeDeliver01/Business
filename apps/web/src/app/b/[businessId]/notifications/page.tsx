"use client";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCheck } from "lucide-react";
import Link from "next/link";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api, fetchClient } from "@/lib/api/client";
import { applyApiError } from "@/lib/forms";
import { useBiz } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

const when = new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default function NotificationsPage() {
  const { businessID, path } = useBiz();
  const qc = useQueryClient();
  const f = useFilters(["unread"] as const);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/notifications/feed", { params: { path, query: { unread: f.values.unread || undefined, limit: 200 } } });
  const rows = q.data?.data ?? [];
  const unread = rows.filter((n) => !n.read_at).length;
  return (
    <>
      <PageHeader title="Notifications" description="Assignments, approvals, mentions and alerts for you, newest first."
        actions={unread > 0 && (
          <Button variant="secondary" onClick={async () => {
            try {
              await fetchClient.POST("/api/v1/businesses/{businessID}/notifications/read", { params: { path } });
              qc.invalidateQueries();
            } catch (e) { applyApiError(e); }
          }}><CheckCheck /> Mark all read</Button>
        )} />
      <div role="tablist" aria-label="Show" className="mb-4 flex w-fit gap-1 rounded-lg bg-muted p-1">
        {[["", "All"], ["true", "Unread"]].map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={f.values.unread === k} onClick={() => f.set({ unread: k })}
            className={cn("rounded-md px-3 py-1.5 text-sm font-medium", f.values.unread === k ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground")}>{l}</button>
        ))}
      </div>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty title="No notifications" /> : (
          <ul>
            {rows.map((n) => {
              const body = (
                <div className="flex items-start gap-3 px-5 py-3.5 hover:bg-muted/60">
                  <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.read_at ? "bg-transparent" : "bg-m3-error")} aria-label={n.read_at ? undefined : "Unread"} />
                  <div className="min-w-0 flex-1">
                    <p className={cn("text-sm", !n.read_at && "font-semibold")}>{n.title}</p>
                    {n.body && <p className="text-sm text-muted-foreground">{n.body}</p>}
                  </div>
                  <span className="shrink-0 text-xs text-muted-foreground tabular">{when.format(new Date(n.created_at))}</span>
                </div>
              );
              return <li key={n.id} className="border-b last:border-0">{n.link ? <Link href={`/b/${businessID}${n.link}`}>{body}</Link> : body}</li>;
            })}
          </ul>
        )}
      </Card>
    </>
  );
}
