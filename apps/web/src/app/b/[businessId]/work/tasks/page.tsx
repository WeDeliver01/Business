"use client";
import { LayoutList, Plus, Search, SquareKanban } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { CountTile } from "@/components/biz/detail";
import { PersonSelect } from "@/components/biz/people";
import { priorities, statusLabel, TaskDialog, useWorkProjects } from "@/components/biz/work";
import { WorkNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

const keys = ["view", "status", "due", "priority", "project_id", "customer_id", "assignee", "label", "q", "layout", "new"] as const;
const boardColumns = ["todo", "in_progress", "blocked", "done"] as const;

export default function TasksPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const f = useFilters(keys);
  const v = f.values;
  const team = can("work.view");
  const board = v.layout === "board";
  const { new: _n, layout: _l, ...rest } = f.query;
  const query = { ...rest, view: v.view || (v.customer_id || v.project_id || v.assignee ? "all" : "mine"), status: board ? (v.status || "all") : v.status || undefined };
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/tasks", { params: { path, query } });
  const sum = $api.useQuery("get", "/api/v1/businesses/{businessID}/tasks/summary", { params: { path } });
  const projects = useWorkProjects().data?.data ?? [];
  const rows = q.data?.data ?? [];
  const s = sum.data;
  const b = `/b/${businessID}`;
  const views: [string, string][] = [["mine", "Assigned to me"], ["created", "Created by me"], ...(team ? [["all", "Everyone"], ["unassigned", "Unassigned"]] as [string, string][] : [])];

  return (
    <>
      <PageHeader eyebrow="Work" title="Tasks" description="What needs doing, by whom and by when. Tasks link to customers, leads and projects."
        actions={<Button onClick={() => f.set({ new: "1" })}><Plus /> New task</Button>} />
      <WorkNav />
      {s && (
        <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <CountTile label="My open tasks" value={s.mine_open} href={`${b}/work/tasks?view=mine`} />
          <CountTile label="My overdue" value={s.mine_overdue} href={`${b}/work/tasks?view=mine&due=overdue`} tone={s.mine_overdue > 0 ? "critical" : "neutral"} />
          <CountTile label="Due this week" value={s.mine_due_week} href={`${b}/work/tasks?view=mine&due=week`} hint={`${s.mine_due_today} today`} />
          {s.team_visible
            ? <CountTile label="Team overdue" value={s.team_overdue} href={`${b}/work/tasks?view=all&due=overdue`} tone={s.team_overdue > 0 ? "attention" : "neutral"} hint={`${s.unassigned} unassigned · ${s.due_30d ? Math.round((s.on_time_30d / s.due_30d) * 100) : 100}% on time, 30 days`} />
            : <CountTile label="Done, last 30 days" value={s.done_30d} />}
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div role="tablist" aria-label="Whose tasks" className="flex flex-wrap gap-1 rounded-lg bg-muted p-1">
          {views.map(([k, label]) => (
            <button key={k} type="button" role="tab" aria-selected={query.view === k}
              className={cn("rounded-md px-3 py-1.5 text-sm font-medium", query.view === k ? "bg-card shadow-sm" : "text-muted-foreground hover:text-foreground")}
              onClick={() => f.set({ view: k === "mine" ? "" : k, assignee: "" })}>{label}</button>
          ))}
        </div>
        <div className="ml-auto flex gap-1 rounded-lg bg-muted p-1">
          <button type="button" aria-label="List" aria-pressed={!board} onClick={() => f.set({ layout: "" })} className={cn("rounded-md p-1.5", !board ? "bg-card shadow-sm" : "text-muted-foreground")}><LayoutList className="size-4" /></button>
          <button type="button" aria-label="Board" aria-pressed={board} onClick={() => f.set({ layout: "board" })} className={cn("rounded-md p-1.5", board ? "bg-card shadow-sm" : "text-muted-foreground")}><SquareKanban className="size-4" /></button>
        </div>
      </div>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="relative">
          <span className="sr-only">Search tasks</span>
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input className="h-9 w-56 pl-9" placeholder="Title or number" defaultValue={v.q} onKeyDown={(e) => e.key === "Enter" && f.set({ q: e.currentTarget.value })} onBlur={(e) => f.set({ q: e.target.value })} />
        </label>
        {!board && (
          <Select aria-label="Status" className="h-9 w-40" value={v.status} onChange={(e) => f.set({ status: e.target.value })}>
            <option value="">Open</option>
            {["todo", "in_progress", "blocked"].map((k) => <option key={k} value={k}>{statusLabel[k]}</option>)}
            <option value="closed">Done or cancelled</option>
            <option value="all">All</option>
          </Select>
        )}
        <Select aria-label="Due" className="h-9 w-36" value={v.due} onChange={(e) => f.set({ due: e.target.value })}>
          <option value="">Any due date</option><option value="overdue">Overdue</option><option value="today">Due today</option><option value="week">Due this week</option><option value="none">No due date</option>
        </Select>
        <Select aria-label="Priority" className="h-9 w-36" value={v.priority} onChange={(e) => f.set({ priority: e.target.value })}>
          <option value="">Any priority</option>{priorities.map((p) => <option key={p} value={p}>{p}</option>)}
        </Select>
        <Select aria-label="Project" className="h-9 w-48" value={v.project_id} onChange={(e) => f.set({ project_id: e.target.value })}>
          <option value="">Any project</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
        </Select>
        {team && <PersonSelect id="tk-assignee" aria-label="Assignee" className="h-9 w-44" value={v.assignee} onChange={(assignee) => f.set({ assignee, view: assignee ? "all" : v.view })} none="Anyone" />}
        {(v.label || v.customer_id) && (
          <Button variant="ghost" size="sm" onClick={() => f.set({ label: "", customer_id: "" })}>
            {v.label && <>Label: {v.label} </>}{v.customer_id && (rows[0]?.customer_name ? `Customer: ${rows[0].customer_name} ` : "Customer filter ")}· clear
          </Button>
        )}
      </div>
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-64" /> : board ? <Board tasks={rows} onMoved={() => { q.refetch(); sum.refetch(); }} /> : (
        <Card>
          {rows.length === 0 ? <Empty title="No tasks here" body="Change the filters, or create a task." /> : (
            <Table>
              <THead><TR className="hover:bg-transparent"><TH>Task</TH><TH>Linked to</TH><TH>Assignee</TH><TH>Priority</TH><TH>Status</TH><TH>Due</TH></TR></THead>
              <TBody>
                {rows.map((t) => (
                  <TR key={t.id}>
                    <TD className="max-w-md">
                      <Link href={`${b}/work/tasks/${t.id}`} className="font-medium hover:underline">{t.title}</Link>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        {t.number}
                        {t.checklist_total > 0 && <span>· {t.checklist_done}/{t.checklist_total} checked</span>}
                        {t.comment_count > 0 && <span>· {t.comment_count} comments</span>}
                        {(t.labels ?? []).map((l) => <button key={l} type="button" onClick={() => f.set({ label: l })}><Badge>{l}</Badge></button>)}
                      </div>
                    </TD>
                    <TD className="text-sm"><Linked t={t} b={b} /></TD>
                    <TD>{t.assignee_name ?? <span className="text-muted-foreground">Unassigned</span>}</TD>
                    <TD><StatusBadge status={t.priority} /></TD>
                    <TD><StatusBadge status={t.status} /></TD>
                    <TD className={cn("tabular", t.overdue ? "font-semibold text-critical" : "text-muted-foreground")}>{t.due_date ? date(t.due_date) : "-"}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          )}
        </Card>
      )}
      {v.new && <TaskDialog onClose={() => f.set({ new: "" })} customerId={v.customer_id || undefined} projectId={v.project_id || undefined} />}
    </>
  );
}

function Linked({ t, b }: { t: Schemas["Task"]; b: string }) {
  const parts: React.ReactNode[] = [];
  if (t.project_id) parts.push(<Link key="p" className="hover:underline" href={`${b}/work/projects/${t.project_id}`}>{t.project_name}</Link>);
  if (t.customer_id) parts.push(<Link key="c" className="hover:underline" href={`${b}/crm/customers/${t.customer_id}`}>{t.customer_name}</Link>);
  if (t.lead_id) parts.push(<Link key="l" className="hover:underline" href={`${b}/crm/leads/${t.lead_id}`}>{t.lead_name}</Link>);
  if (parts.length === 0) return <span className="text-muted-foreground">-</span>;
  return <span className="grid gap-0.5">{parts}</span>;
}

function Board({ tasks, onMoved }: { tasks: Schemas["Task"][]; onMoved: () => void }) {
  const { businessID, path } = useBiz();
  const [drag, setDrag] = useState<Schemas["Task"] | null>(null);
  const move = async (t: Schemas["Task"], status: string) => {
    if (t.status === status) return;
    try {
      if (status === "done") await fetchClient.POST("/api/v1/businesses/{businessID}/tasks/{id}/complete", { params: { path: { ...path, id: t.id } } });
      else await fetchClient.PATCH("/api/v1/businesses/{businessID}/tasks/{id}", { params: { path: { ...path, id: t.id } }, body: { status, version: t.version } });
      toast.success(`${t.number} moved to ${statusLabel[status]}`);
      onMoved();
    } catch (e) { applyApiError(e); }
  };
  return (
    <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
      {boardColumns.map((col) => {
        const items = tasks.filter((t) => t.status === col);
        return (
          <section key={col} aria-label={statusLabel[col]} className="flex min-h-48 flex-col rounded-xl bg-muted/60 p-3"
            onDragOver={(e) => e.preventDefault()} onDrop={() => { if (drag) move(drag, col); setDrag(null); }}>
            <h2 className="mb-3 flex items-center justify-between text-sm font-semibold">{statusLabel[col]} <span className="text-muted-foreground tabular">{items.length}</span></h2>
            <ul className="grid gap-2">
              {items.map((t) => (
                <li key={t.id} draggable onDragStart={() => setDrag(t)} className="cursor-grab rounded-lg border bg-card p-3 shadow-sm">
                  <Link href={`/b/${businessID}/work/tasks/${t.id}`} className="text-sm font-medium hover:underline">{t.title}</Link>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>{t.assignee_name ?? "Unassigned"}</span>
                    {t.due_date && <span className={cn(t.overdue && "font-semibold text-critical")}>{date(t.due_date)}</span>}
                    {t.priority !== "normal" && <StatusBadge status={t.priority} />}
                  </div>
                  <Select aria-label={`Move ${t.title}`} className="mt-2 h-8 text-xs" value={t.status} onChange={(e) => move(t, e.target.value)}>
                    {boardColumns.map((c) => <option key={c} value={c}>{statusLabel[c]}</option>)}
                  </Select>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
