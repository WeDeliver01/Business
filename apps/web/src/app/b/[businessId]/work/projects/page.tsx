"use client";
import { CalendarClock, Plus, Search, Users } from "lucide-react";
import Link from "next/link";
import { Progress } from "@/components/biz/detail";
import { ProjectDialog, projectStatuses } from "@/components/biz/work";
import { WorkNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/input";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

const keys = ["status", "health", "q", "customer_id", "mine", "new"] as const;

export default function ProjectsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const f = useFilters(keys);
  const { new: _n, ...query } = f.query;
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/work/projects", { params: { path, query } });
  const rows = q.data?.data ?? [];
  const b = `/b/${businessID}`;
  return (
    <>
      <PageHeader eyebrow="Work" title="Projects" description="Delivery: milestones, tasks, people and health. Budgets and profitability are in Finance."
        actions={can("work.manage") && <Button onClick={() => f.set({ new: "1" })}><Plus /> New project</Button>} />
      <WorkNav />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="relative">
          <span className="sr-only">Search projects</span>
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input className="h-9 w-56 pl-9" placeholder="Name or code" defaultValue={f.values.q} onKeyDown={(e) => e.key === "Enter" && f.set({ q: e.currentTarget.value })} onBlur={(e) => f.set({ q: e.target.value })} />
        </label>
        <Select aria-label="Status" className="h-9 w-40" value={f.values.status} onChange={(e) => f.set({ status: e.target.value })}>
          <option value="">Current</option>{projectStatuses.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}<option value="all">All</option>
        </Select>
        <Select aria-label="Health" className="h-9 w-44" value={f.values.health} onChange={(e) => f.set({ health: e.target.value })}>
          <option value="">Any health</option><option value="attention">Needs attention</option><option value="on_track">On track</option><option value="at_risk">At risk</option><option value="off_track">Off track</option>
        </Select>
        <label className="flex h-9 items-center gap-2 text-sm"><input type="checkbox" checked={f.values.mine === "true"} onChange={(e) => f.set({ mine: e.target.checked ? "true" : "" })} /> Mine only</label>
        {f.values.customer_id && <Button variant="ghost" size="sm" onClick={() => f.set({ customer_id: "" })}>Customer: {rows[0]?.customer_name ?? "selected"} · clear</Button>}
      </div>
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-64" /> : rows.length === 0 ? <Card><Empty title="No projects here" body="Change the filters, or start a project." /></Card> : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {rows.map((p) => (
            <Link key={p.id} href={`${b}/work/projects/${p.id}`} className="group">
              <Card className="h-full transition-shadow group-hover:shadow-md">
                <CardContent className="grid gap-3 p-5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-xs text-muted-foreground">{p.code}{p.customer_name ? ` · ${p.customer_name}` : " · internal"}</p>
                      <h2 className="truncate font-semibold group-hover:underline">{p.name}</h2>
                    </div>
                    <StatusBadge status={p.status} />
                  </div>
                  <div>
                    <div className="mb-1 flex justify-between text-xs"><span className="text-muted-foreground">{p.tasks_done} of {p.tasks_total} tasks done</span><span className="tabular">{p.progress_bp != null ? `${Math.round(p.progress_bp / 100)}%` : "-"}</span></div>
                    <Progress bp={p.progress_bp ?? 0} />
                  </div>
                  <p className={cn("text-sm", p.health === "on_track" ? "text-good" : p.health === "off_track" ? "text-critical" : "text-warning")}>
                    <StatusBadge status={p.health} /> <span className="ml-1">{p.health_reason}</span>
                  </p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    {p.next_milestone && <span className="flex items-center gap-1"><CalendarClock className="size-3.5" /> {p.next_milestone}{p.next_milestone_date ? `, ${date(p.next_milestone_date)}` : ""}</span>}
                    <span className="flex items-center gap-1"><Users className="size-3.5" /> {p.member_count} · lead {p.owner_name ?? "none"}</span>
                    {p.end_date && <span>ends {date(p.end_date)}</span>}
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
      {f.values.new && <ProjectDialog onClose={() => f.set({ new: "" })} />}
    </>
  );
}
