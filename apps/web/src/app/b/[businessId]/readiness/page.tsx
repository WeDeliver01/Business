"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Save } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ReadinessNav } from "@/components/docs/navs";
import { CheckRow } from "@/components/readiness/check-row";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api, fetchClient } from "@/lib/api/client";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";

const gradeText: Record<string, string> = {
  ready: "Your records would stand up to a lender's or investor's review.",
  nearly_ready: "Close. Fix the items below and your records will stand up to review.",
  not_ready: "A funder would find gaps. Start with the steps below; each says exactly what to do.",
};

export default function ReadinessPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/readiness", { params: { path } });
  const [saving, setSaving] = useState(false);
  const a = q.data;

  async function record() {
    setSaving(true);
    try {
      await fetchClient.POST("/api/v1/businesses/{businessID}/readiness/assessments", { params: { path } });
      toast.success("Assessment recorded");
      qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <PageHeader title="Financial Readiness" description="How ready your books are for a loan, an investor or an audit. Each point is earned from something the app can verify."
        actions={can("readiness.manage") && <Button variant="secondary" loading={saving} onClick={record}><Save /> Record today&apos;s score</Button>} />
      <ReadinessNav />
      <ErrorNote error={q.error} className="mb-4" />
      {!a ? <Skeleton className="h-96" /> : (
        <div className="grid gap-6">
          <Card className="grid gap-6 p-6 md:grid-cols-[auto_1fr] md:items-center">
            <div className="flex items-center gap-5">
              <div className="relative size-28" role="img" aria-label={`Score ${a.score} out of 100`}>
                <svg viewBox="0 0 36 36" className="size-28 -rotate-90">
                  <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--color-muted)" strokeWidth="3" />
                  <circle cx="18" cy="18" r="15.5" fill="none" strokeWidth="3" strokeLinecap="round" pathLength={100} strokeDasharray={`${a.score} 100`}
                    stroke={a.grade === "ready" ? "var(--color-good-mark)" : a.grade === "nearly_ready" ? "var(--color-warning-mark)" : "var(--color-critical-mark)"} />
                </svg>
                <span className="tabular absolute inset-0 grid place-items-center text-3xl font-semibold">{a.score}</span>
              </div>
              <div>
                <StatusBadge status={a.grade} />
                <p className="mt-2 max-w-xs text-sm text-muted-foreground">{gradeText[a.grade]}</p>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {(a.categories ?? []).map((c) => (
                <div key={c.key}>
                  <div className="flex justify-between text-sm"><span>{c.label}</span><span className="tabular text-muted-foreground">{c.points} / {c.max_points}</span></div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden><div className="h-full rounded-full bg-series-1" style={{ width: `${c.score}%` }} /></div>
                </div>
              ))}
            </div>
          </Card>
          {(a.next_steps ?? []).length > 0 && (
            <Card>
              <CardHeader><CardTitle>Do these next</CardTitle></CardHeader>
              <CardContent><ul>{(a.next_steps ?? []).map((c) => <CheckRow key={c.key} c={c} businessId={businessID} />)}</ul></CardContent>
            </Card>
          )}
          <div className="grid gap-6 lg:grid-cols-2">
            {(a.categories ?? []).map((cat) => (
              <Card key={cat.key}>
                <CardHeader><CardTitle>{cat.label}</CardTitle><span className="tabular text-sm text-muted-foreground">{cat.score}%</span></CardHeader>
                <CardContent><ul>{(a.checks ?? []).filter((c) => c.category === cat.key).map((c) => <CheckRow key={c.key} c={c} businessId={businessID} />)}</ul></CardContent>
              </Card>
            ))}
          </div>
        </div>
      )}
    </>
  );
}
