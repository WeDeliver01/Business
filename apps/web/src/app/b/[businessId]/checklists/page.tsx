"use client";
import { Play } from "lucide-react";
import Link from "next/link";
import { StartRunDialog, checklistCategories } from "@/components/biz/checklists";
import { CountTile, Progress } from "@/components/biz/detail";
import { ChecklistsNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

const keys = ["status", "category", "mine", "attention", "start"] as const;
const subjectPath: Record<string, string> = { employee: "team", project: "work/projects", customer: "crm/customers", asset: "assets" };

export default function ChecklistsPage() {
  const { businessID, path } = useBiz();
  const f = useFilters(keys);
  const { attention, start: _s, ...query } = f.query;
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/workflow-runs", { params: { path, query } });
  const all = q.data?.data ?? [];
  const rows = attention === "overdue" ? all.filter((r) => r.steps_overdue > 0) : all;
  const b = `/b/${businessID}`;
  return (
    <>
      <PageHeader eyebrow="Work" title="Checklists" description="Repeatable processes run step by step: onboarding, offboarding, inspections and routines. Each step has an owner and a date."
        actions={<Button onClick={() => f.set({ start: "1" })}><Play /> Start a checklist</Button>} />
      <ChecklistsNav />
      {f.values.status === "" && (
        <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <CountTile label="Active" value={all.length} />
          <CountTile label="With overdue steps" value={all.filter((r) => r.steps_overdue > 0).length} href={`${b}/checklists?attention=overdue`} tone={all.some((r) => r.steps_overdue > 0) ? "critical" : "neutral"} />
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Select aria-label="Status" className="h-9 w-40" value={f.values.status} onChange={(e) => f.set({ status: e.target.value })}>
          <option value="">Active</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option><option value="all">All</option>
        </Select>
        <Select aria-label="Category" className="h-9 w-44" value={f.values.category} onChange={(e) => f.set({ category: e.target.value })}>
          <option value="">Any category</option>{checklistCategories.map((c) => <option key={c} value={c}>{c}</option>)}
        </Select>
        <label className="flex h-9 items-center gap-2 text-sm"><input type="checkbox" checked={f.values.mine === "true"} onChange={(e) => f.set({ mine: e.target.checked ? "true" : "" })} /> Involving me</label>
        <label className="flex h-9 items-center gap-2 text-sm"><input type="checkbox" checked={attention === "overdue"} onChange={(e) => f.set({ attention: e.target.checked ? "overdue" : "" })} /> Overdue steps only</label>
      </div>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty title="No checklists here" body="Start one from a template." /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Checklist</TH><TH>About</TH><TH>Owner</TH><TH>Progress</TH><TH>Due</TH><TH>Status</TH></TR></THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id}>
                  <TD><Link className="font-medium hover:underline" href={`${b}/checklists/${r.id}`}>{r.name}</Link><div className="text-xs text-muted-foreground">{r.number} · {r.category}</div></TD>
                  <TD>{r.subject_id && r.subject_type ? <Link className="hover:underline" href={`${b}/${subjectPath[r.subject_type]}/${r.subject_id}`}>{r.subject_name}</Link> : <span className="text-muted-foreground">-</span>}</TD>
                  <TD>{r.owner_name ?? "-"}</TD>
                  <TD className="w-48">
                    <div className="flex items-center gap-2"><Progress bp={r.steps_total ? Math.round((r.steps_done / r.steps_total) * 10000) : 0} className="flex-1" /><span className="text-xs tabular">{r.steps_done}/{r.steps_total}</span></div>
                    {r.steps_overdue > 0 && <p className="mt-0.5 text-xs font-semibold text-critical">{r.steps_overdue} overdue</p>}
                  </TD>
                  <TD className={cn("tabular", r.steps_overdue > 0 ? "text-critical" : "text-muted-foreground")}>{r.due_date ? date(r.due_date) : "-"}</TD>
                  <TD><StatusBadge status={r.status} /></TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {f.values.start && <StartRunDialog onClose={() => f.set({ start: "" })} />}
    </>
  );
}
