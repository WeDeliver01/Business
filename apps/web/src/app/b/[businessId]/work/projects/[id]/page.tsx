"use client";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Flag, Pencil, Plus, UserPlus, X } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Comments } from "@/components/biz/comments";
import { BackLink, CountTile, DetailList, Progress } from "@/components/biz/detail";
import { Avatar, PersonSelect } from "@/components/biz/people";
import { ProjectDialog, TaskDialog, TaskList } from "@/components/biz/work";
import { DocumentsCard } from "@/components/docs/documents-card";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/input";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const b = `/b/${businessID}`;
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/work/projects/{id}", { params: { path: { ...path, id } } });
  const tasks = $api.useQuery("get", "/api/v1/businesses/{businessID}/tasks", { params: { path, query: { project_id: id, status: "all" } } });
  const [dialog, setDialog] = useState<"" | "edit" | "task" | "milestone" | "member">("");
  const [milestoneFor, setMilestoneFor] = useState<string | undefined>();
  const p = q.data;
  const manage = can("work.manage");
  const all = tasks.data?.data ?? [];
  const open = all.filter((t) => t.status !== "done" && t.status !== "cancelled");
  const done = all.filter((t) => t.status === "done");

  const call = async (fn: () => Promise<unknown>, msg: string) => {
    try { await fn(); toast.success(msg); qc.invalidateQueries(); } catch (e) { applyApiError(e); }
  };

  return (
    <>
      <BackLink href={`${b}/work/projects`}>Projects</BackLink>
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-64" /> : p && (
        <>
          <PageHeader eyebrow={p.code} title={p.name}
            description={<span className="flex flex-wrap items-center gap-2"><StatusBadge status={p.status} /><StatusBadge status={p.health} /><span>{p.health_reason}</span>
              {p.customer_id && <> · for <Link className="font-medium hover:underline" href={`${b}/crm/customers/${p.customer_id}`}>{p.customer_name}</Link></>}</span>}
            actions={
              <>
                {p.can_edit && <Button variant="secondary" onClick={() => setDialog("edit")}><Pencil /> Edit</Button>}
                <Button onClick={() => { setMilestoneFor(undefined); setDialog("task"); }}><Plus /> Task</Button>
              </>
            } />
          <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <CountTile label="Progress" value={p.progress_bp != null ? `${Math.round(p.progress_bp / 100)}%` : "No tasks"} hint={`${p.tasks_done} of ${p.tasks_total} tasks done`} />
            <CountTile label="Overdue tasks" value={p.tasks_overdue} href={`${b}/work/tasks?project_id=${id}&due=overdue&view=all`} tone={p.tasks_overdue > 0 ? "critical" : "neutral"} />
            <CountTile label="Milestones" value={`${p.milestones_done} of ${p.milestones_total}`} tone={p.milestones_late > 0 ? "attention" : "neutral"} hint={p.milestones_late > 0 ? `${p.milestones_late} late` : p.next_milestone ? `next: ${p.next_milestone}` : undefined} />
            <CountTile label="Dates" value={p.end_date ? date(p.end_date) : "Open ended"} hint={p.start_date ? `started ${date(p.start_date)}` : undefined} />
          </div>
          <div className="grid gap-6 xl:grid-cols-3">
            <div className="grid content-start gap-6 xl:col-span-2">
              <Card>
                <CardHeader>
                  <div><CardTitle>Milestones</CardTitle><CardDescription>Tick one off when it is delivered</CardDescription></div>
                  {p.can_edit && <Button size="sm" variant="secondary" onClick={() => setDialog("milestone")}><Flag /> Milestone</Button>}
                </CardHeader>
                <CardContent>
                  {(p.milestones ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No milestones yet. Break the work into a few dated deliverables.</p> : (
                    <ol className="grid gap-2">
                      {(p.milestones ?? []).map((m) => (
                        <li key={m.id} className="flex items-center gap-3 rounded-lg border px-3 py-2">
                          <input type="checkbox" aria-label={`${m.name} delivered`} checked={!!m.completed_at} disabled={!p.can_edit}
                            onChange={(e) => call(() => fetchClient.PATCH("/api/v1/businesses/{businessID}/milestones/{id}", { params: { path: { ...path, id: m.id } }, body: { completed: e.target.checked } }), e.target.checked ? "Milestone delivered" : "Milestone reopened")} />
                          <div className="min-w-0 flex-1">
                            <p className={cn("text-sm font-medium", m.completed_at && "text-muted-foreground line-through")}>{m.name}</p>
                            <p className="text-xs text-muted-foreground">{m.tasks_done} of {m.tasks_total} tasks{m.completed_at ? ` · delivered ${date(m.completed_at)}` : ""}</p>
                          </div>
                          <span className={cn("text-xs tabular", m.late ? "font-semibold text-critical" : "text-muted-foreground")}>{m.due_date ? date(m.due_date) : "No date"}</span>
                          <Button size="sm" variant="ghost" onClick={() => { setMilestoneFor(m.id); setDialog("task"); }} aria-label={`Add a task to ${m.name}`}><Plus /></Button>
                        </li>
                      ))}
                    </ol>
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader><div><CardTitle>Open tasks</CardTitle><CardDescription>{open.length} open, {done.length} done</CardDescription></div>
                  <Link className="text-sm font-semibold hover:underline" href={`${b}/work/tasks?project_id=${id}&view=all&layout=board`}>Board</Link></CardHeader>
                <CardContent><TaskList tasks={open} empty="No open tasks on this project." /></CardContent>
              </Card>
              <Comments entityType="project" entityId={id} />
            </div>
            <div className="grid content-start gap-6">
              {p.finance ? <FinancePanel f={p.finance} projectId={id} /> : (
                <Card><CardContent className="p-5 text-sm text-muted-foreground">Budgets, costs and profitability for this project are kept in Finance.</CardContent></Card>
              )}
              <Card>
                <CardHeader>
                  <CardTitle>People</CardTitle>
                  {manage && <Button size="sm" variant="ghost" onClick={() => setDialog("member")}><UserPlus /> Add</Button>}
                </CardHeader>
                <CardContent>
                  <ul className="grid gap-2">
                    {(p.members ?? []).map((m) => (
                      <li key={m.user_id} className="flex items-center gap-3 text-sm">
                        <Avatar name={m.name} />
                        <div className="min-w-0 flex-1"><p className="truncate font-medium">{m.name}</p><p className="text-xs text-muted-foreground">{m.role} · {m.open_tasks} open tasks</p></div>
                        {manage && m.user_id !== p.owner_user_id && (
                          <button type="button" aria-label={`Remove ${m.name}`} onClick={() => call(() => fetchClient.DELETE("/api/v1/businesses/{businessID}/work/projects/{id}/members/{userID}", { params: { path: { ...path, id, userID: m.user_id } } }), "Removed from the project")}>
                            <X className="size-4 text-muted-foreground" />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle>About</CardTitle></CardHeader>
                <CardContent>
                  <DetailList cols={1} items={[
                    ["Project lead", p.owner_name],
                    ["Customer", p.customer_id ? <Link className="hover:underline" href={`${b}/crm/customers/${p.customer_id}`}>{p.customer_name}</Link> : "Internal"],
                    ["Scope", p.description && <span className="whitespace-pre-line">{p.description}</span>],
                  ]} />
                </CardContent>
              </Card>
              <DocumentsCard linkedType="project" linkedId={id} />
            </div>
          </div>
          {dialog === "edit" && <ProjectDialog project={p} onClose={() => setDialog("")} />}
          {dialog === "task" && <TaskDialog projectId={id} milestoneId={milestoneFor} customerId={p.customer_id ?? undefined} navigate={false} onClose={() => setDialog("")} />}
          {dialog === "milestone" && <MilestoneDialog projectId={id} onClose={() => setDialog("")} />}
          {dialog === "member" && <MemberDialog projectId={id} existing={(p.members ?? []).map((m) => m.user_id)} onClose={() => setDialog("")} />}
        </>
      )}
    </>
  );
}

function FinancePanel({ f, projectId }: { f: Schemas["ProjectFinance"]; projectId: string }) {
  const { businessID } = useBiz();
  const b = `/b/${businessID}`;
  const used = f.budget_cost_cents ? Math.round(((f.cost_cents + f.committed_cents) / f.budget_cost_cents) * 10000) : null;
  return (
    <Card>
      <CardHeader>
        <div><CardTitle>Budget and profitability</CardTitle><CardDescription>Posted figures from the books</CardDescription></div>
        <Link href={`${b}/finance/costing`} className="inline-flex items-center gap-1 text-sm font-semibold whitespace-nowrap hover:underline">Finance <ArrowRight className="size-4" /></Link>
      </CardHeader>
      <CardContent className="grid gap-4">
        <DetailList cols={1} items={[
          ["Revenue", <Link key="r" className="hover:underline" href={`${b}/finance/transactions?project_id=${projectId}&type=revenue`}>{money(f.revenue_cents)}{f.budget_revenue_cents != null && <span className="text-muted-foreground"> of {money(f.budget_revenue_cents, { whole: true })}</span>}</Link>],
          ["Cost", <Link key="c" className="hover:underline" href={`${b}/finance/transactions?project_id=${projectId}&type=expense`}>{money(f.cost_cents)}{f.budget_cost_cents != null && <span className="text-muted-foreground"> of {money(f.budget_cost_cents, { whole: true })}</span>}</Link>],
          ["Committed on open orders", money(f.committed_cents)],
          ["Margin", <span key="m" className={cn(f.margin_cents < 0 && "font-semibold text-critical")}>{money(f.margin_cents)}{f.margin_bp != null && ` (${(f.margin_bp / 100).toFixed(1)}%)`}</span>],
        ]} />
        {used != null && (
          <div>
            <div className="mb-1 flex justify-between text-xs"><span className="text-muted-foreground">Cost budget used, including commitments</span><span className={cn("tabular", used > 10000 && "font-semibold text-critical")}>{Math.round(used / 100)}%</span></div>
            <Progress bp={Math.min(used, 10000)} />
          </div>
        )}
        <p className="text-xs text-muted-foreground">{f.definition}</p>
      </CardContent>
    </Card>
  );
}

function MilestoneDialog({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const { path } = useBiz();
  const [v, setV] = useState({ name: "", due: "" });
  return (
    <FormDialog title="Add a milestone" submitLabel="Add" success="Milestone added" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/work/projects/{id}/milestones", { params: { path: { ...path, id: projectId } }, body: { name: v.name, due_date: orNull(v.due) } })}>
      <Field label="Deliverable" htmlFor="ms-name"><Input id="ms-name" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="Site handover" /></Field>
      <Field label="Due" htmlFor="ms-due"><Input id="ms-due" type="date" value={v.due} onChange={(e) => setV({ ...v, due: e.target.value })} /></Field>
    </FormDialog>
  );
}

function MemberDialog({ projectId, existing, onClose }: { projectId: string; existing: string[]; onClose: () => void }) {
  const { path } = useBiz();
  const [v, setV] = useState({ user: "", role: "member" });
  return (
    <FormDialog title="Add someone to the project" submitLabel="Add" success="Added to the project" onClose={onClose} disabled={!v.user || existing.includes(v.user)}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/work/projects/{id}/members", { params: { path: { ...path, id: projectId } }, body: { user_id: v.user, role: v.role } })}>
      <Field label="Person" htmlFor="pm-user"><PersonSelect id="pm-user" value={v.user} onChange={(user) => setV({ ...v, user })} none="Choose someone" /></Field>
      <Field label="Role" htmlFor="pm-role"><Select id="pm-role" value={v.role} onChange={(e) => setV({ ...v, role: e.target.value })}><option value="member">Member</option><option value="lead">Lead</option></Select></Field>
    </FormDialog>
  );
}
