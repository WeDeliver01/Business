"use client";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { LeadDialog, leadLine, useStages } from "@/components/biz/crm";
import { CountTile } from "@/components/biz/detail";
import { CRMNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { money, pct } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

export default function PipelinePage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const b = `/b/${businessID}`;
  const stages = useStages();
  const leads = $api.useQuery("get", "/api/v1/businesses/{businessID}/leads", { params: { path, query: { status: "open" } } });
  const summary = $api.useQuery("get", "/api/v1/businesses/{businessID}/crm/summary", { params: { path } });
  const [adding, setAdding] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const s = summary.data;
  const open = (stages.data?.data ?? []).filter((x) => x.is_active && x.outcome === "open");
  const rows = leads.data?.data ?? [];

  const move = async (lead: Schemas["Lead"], stageId: string) => {
    if (lead.stage_id === stageId) return;
    try {
      await fetchClient.POST("/api/v1/businesses/{businessID}/leads/{id}/stage", { params: { path: { ...path, id: lead.id } }, body: { stage_id: stageId } });
      toast.success(`${lead.contact_name} moved`);
      leads.refetch();
      summary.refetch();
    } catch (e) { applyApiError(e); }
  };

  return (
    <>
      <PageHeader title="Customers and pipeline" description="Leads by stage. Drag a card to move it; open it to log calls, set the next step or convert it to a customer."
        actions={can("crm.manage") && <Button onClick={() => setAdding(true)}><Plus /> New lead</Button>} />
      <CRMNav />
      <ErrorNote error={leads.error ?? summary.error} className="mb-4" />
      {s && (
        <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <CountTile label="Open leads" value={s.open_leads} href={`${b}/crm/leads`} />
          <CountTile label="Open pipeline" value={money(s.open_value_cents, { whole: true })} href={`${b}/crm/leads`} />
          <CountTile label="Next steps overdue" value={s.actions_overdue} tone={s.actions_overdue ? "critical" : "neutral"} href={`${b}/crm/leads?due=overdue`} />
          <CountTile label="Won, last 90 days" value={s.won_90d} href={`${b}/crm/leads?status=won`} hint={`Conversion ${pct(s.conversion_rate_bp, 0)}`} />
          <CountTile label="Customers untouched 60 days" value={s.customers_untouched_60d} tone={s.customers_untouched_60d ? "attention" : "neutral"} href={`${b}/crm/customers?untouched=60`} />
        </div>
      )}
      {stages.isPending || leads.isPending ? <Skeleton className="h-96" /> : (
        <div className="flex gap-4 overflow-x-auto pb-4">
          {open.map((st) => {
            const inStage = rows.filter((l) => l.stage_id === st.id);
            const total = inStage.reduce((a, l) => a + (l.estimated_value_cents ?? 0), 0);
            return (
              <section key={st.id} aria-label={st.name}
                onDragOver={(e) => { if (dragging) e.preventDefault(); }}
                onDrop={(e) => { e.preventDefault(); const l = rows.find((x) => x.id === dragging); setDragging(null); if (l) move(l, st.id); }}
                className={cn("flex w-72 shrink-0 flex-col rounded-xl border bg-muted/50", dragging && "outline-dashed outline-1 outline-border")}>
                <header className="flex items-baseline justify-between gap-2 px-3 py-2.5">
                  <h2 className="text-sm font-semibold">{st.name} <span className="font-normal text-muted-foreground">{inStage.length}</span></h2>
                  <span className="text-xs tabular text-muted-foreground">{money(total, { whole: true })}</span>
                </header>
                <ul className="grid gap-2 px-2 pb-3">
                  {inStage.map((l) => {
                    const late = l.next_action_date && l.next_action_date < new Date().toISOString().slice(0, 10);
                    return (
                      <li key={l.id} draggable={can("crm.manage")} onDragStart={() => setDragging(l.id)} onDragEnd={() => setDragging(null)}
                        className="rounded-lg border bg-card p-3 shadow-ambient">
                        <Link href={`${b}/crm/leads/${l.id}`} className="block text-sm font-semibold hover:underline">{l.contact_name}</Link>
                        <p className="mt-0.5 text-xs text-muted-foreground">{leadLine(l) || l.number}</p>
                        {l.next_action && <p className={cn("mt-1.5 text-xs", late ? "font-semibold text-critical" : "text-muted-foreground")}>{late ? "Overdue: " : "Next: "}{l.next_action}</p>}
                        <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
                          <span>{l.owner_name ?? "Unowned"}</span>
                          {can("crm.manage") && (
                            <label className="sr-only" htmlFor={`mv-${l.id}`}>Move {l.contact_name}</label>
                          )}
                          {can("crm.manage") && (
                            <select id={`mv-${l.id}`} value={l.stage_id} onChange={(e) => move(l, e.target.value)} className="rounded border bg-card px-1 py-0.5 text-xs">
                              {open.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                            </select>
                          )}
                        </div>
                      </li>
                    );
                  })}
                  {inStage.length === 0 && <li className="px-2 py-6 text-center text-xs text-muted-foreground">No leads</li>}
                </ul>
              </section>
            );
          })}
        </div>
      )}
      {adding && <LeadDialog onClose={() => setAdding(false)} />}
    </>
  );
}
