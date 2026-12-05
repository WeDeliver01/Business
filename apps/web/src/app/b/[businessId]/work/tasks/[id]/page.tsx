"use client";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Comments } from "@/components/biz/comments";
import { BackLink, DetailList } from "@/components/biz/detail";
import { PersonSelect } from "@/components/biz/people";
import { priorities, statusLabel, taskStatuses, useWorkProjects } from "@/components/biz/work";
import { DocumentsCard } from "@/components/docs/documents-card";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

export default function TaskPage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const qc = useQueryClient();
  const b = `/b/${businessID}`;
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/tasks/{id}", { params: { path: { ...path, id } } });
  const [editing, setEditing] = useState(false);
  const [item, setItem] = useState("");
  const t = q.data;
  const closed = t?.status === "done" || t?.status === "cancelled";
  const refresh = () => qc.invalidateQueries();

  const patch = async (body: Schemas["TaskInput"], msg: string) => {
    if (!t) return;
    try {
      await fetchClient.PATCH("/api/v1/businesses/{businessID}/tasks/{id}", { params: { path: { ...path, id } }, body: { ...body, version: t.version } });
      toast.success(msg);
      refresh();
    } catch (e) { applyApiError(e); q.refetch(); }
  };
  const call = async (fn: () => Promise<unknown>, msg?: string) => {
    try { await fn(); if (msg) toast.success(msg); refresh(); } catch (e) { applyApiError(e); }
  };

  return (
    <>
      <BackLink href={`${b}/work/tasks`}>Tasks</BackLink>
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-64" /> : t && (
        <>
          <PageHeader eyebrow={t.number} title={t.title}
            description={<span className="flex flex-wrap items-center gap-2"><StatusBadge status={t.status} /><StatusBadge status={t.priority} />{t.overdue && <Badge tone="critical">overdue</Badge>}{(t.labels ?? []).map((l) => <Link key={l} href={`${b}/work/tasks?label=${encodeURIComponent(l)}&view=all`}><Badge>{l}</Badge></Link>)}</span>}
            actions={t.can_edit && (
              <>
                <Button variant="secondary" onClick={() => setEditing(true)}><Pencil /> Edit</Button>
                {!closed && <Button onClick={() => call(() => fetchClient.POST("/api/v1/businesses/{businessID}/tasks/{id}/complete", { params: { path: { ...path, id } } }), "Task completed")}><CheckCircle2 /> Complete</Button>}
              </>
            )} />
          <div className="grid gap-6 xl:grid-cols-3">
            <div className="grid content-start gap-6 xl:col-span-2">
              <Card>
                <CardHeader><CardTitle>Details</CardTitle></CardHeader>
                <CardContent>
                  {t.description ? <p className="text-sm whitespace-pre-line">{t.description}</p> : <p className="text-sm text-muted-foreground">No details written.</p>}
                </CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle>Checklist {t.checklist_total > 0 && <span className="ml-1 text-sm font-normal text-muted-foreground">{t.checklist_done} of {t.checklist_total}</span>}</CardTitle></CardHeader>
                <CardContent>
                  <ul className="grid gap-1">
                    {(t.checklist ?? []).map((c) => (
                      <li key={c.id} className="group -mx-2 flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted/60">
                        <input type="checkbox" aria-label={c.label} checked={!!c.done_at} disabled={!t.can_edit}
                          onChange={(e) => call(() => fetchClient.PATCH("/api/v1/businesses/{businessID}/task-checklist/{id}", { params: { path: { ...path, id: c.id } }, body: { done: e.target.checked } }))} />
                        <span className={cn("flex-1 text-sm", c.done_at && "text-muted-foreground line-through")}>{c.label}</span>
                        {c.done_at && <span className="text-xs text-muted-foreground">{c.done_by_name}, {date(c.done_at)}</span>}
                        {t.can_edit && (
                          <button type="button" aria-label={`Remove ${c.label}`} className="opacity-0 group-hover:opacity-100 focus:opacity-100"
                            onClick={() => call(() => fetchClient.DELETE("/api/v1/businesses/{businessID}/task-checklist/{id}", { params: { path: { ...path, id: c.id } } }))}>
                            <Trash2 className="size-4 text-muted-foreground" />
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                  {t.can_edit && (
                    <form className="mt-3 flex gap-2" onSubmit={(e) => {
                      e.preventDefault();
                      if (!item.trim()) return;
                      call(() => fetchClient.POST("/api/v1/businesses/{businessID}/tasks/{id}/checklist", { params: { path: { ...path, id } }, body: { label: item } })).then(() => setItem(""));
                    }}>
                      <Input aria-label="New checklist item" className="h-9" placeholder="Add a step" value={item} onChange={(e) => setItem(e.target.value)} />
                      <Button size="sm" variant="secondary" type="submit">Add</Button>
                    </form>
                  )}
                </CardContent>
              </Card>
              <Comments entityType="task" entityId={id} />
            </div>
            <div className="grid content-start gap-6">
              <Card>
                <CardHeader><CardTitle>Status</CardTitle></CardHeader>
                <CardContent className="grid gap-4">
                  {t.can_edit && (
                    <Field label="Move to" htmlFor="tk-status">
                      <Select id="tk-status" value={t.status} onChange={(e) => patch({ status: e.target.value }, `Task is now ${(statusLabel[e.target.value] ?? e.target.value).toLowerCase()}`)}>
                        {taskStatuses.map((s) => <option key={s} value={s}>{statusLabel[s]}</option>)}
                      </Select>
                    </Field>
                  )}
                  <DetailList cols={1} items={[
                    ["Assigned to", t.assignee_name ?? "Unassigned"],
                    ["Due", t.due_date ? <span className={cn(t.overdue && "font-semibold text-critical")}>{date(t.due_date)}</span> : "No date"],
                    ["Starts", t.start_date ? date(t.start_date) : null],
                    ["Project", t.project_id && <Link className="hover:underline" href={`${b}/work/projects/${t.project_id}`}>{t.project_name}</Link>],
                    ["Milestone", t.milestone_name],
                    ["Customer", t.customer_id && <Link className="hover:underline" href={`${b}/crm/customers/${t.customer_id}`}>{t.customer_name}</Link>],
                    ["Lead", t.lead_id && <Link className="hover:underline" href={`${b}/crm/leads/${t.lead_id}`}>{t.lead_name}</Link>],
                    ["Created", `${t.created_by_name}, ${date(t.created_at)}`],
                    ...(t.completed_at ? [["Completed", `${t.completed_by_name ?? ""}, ${date(t.completed_at)}`] as [string, string]] : []),
                  ]} />
                </CardContent>
              </Card>
              <DocumentsCard linkedType="task" linkedId={id} category="other" />
            </div>
          </div>
          {editing && <EditTask task={t} onClose={() => setEditing(false)} />}
        </>
      )}
    </>
  );
}

function EditTask({ task, onClose }: { task: Schemas["TaskDetail"]; onClose: () => void }) {
  const { path } = useBiz();
  const projects = useWorkProjects().data?.data ?? [];
  const [v, setV] = useState({
    title: task.title, description: task.description ?? "", priority: task.priority, assignee: task.assignee_user_id ?? "", due: task.due_date ?? "",
    start: task.start_date ?? "", project: task.project_id ?? "", labels: (task.labels ?? []).join(", "),
  });
  return (
    <FormDialog wide title={`Edit ${task.number}`} submitLabel="Save" success="Task saved" onClose={onClose}
      onSubmit={() => fetchClient.PATCH("/api/v1/businesses/{businessID}/tasks/{id}", {
        params: { path: { ...path, id: task.id } },
        body: {
          version: task.version, title: v.title, description: v.description, priority: v.priority, assignee_user_id: orNull(v.assignee), unassign: v.assignee === "" && !!task.assignee_user_id,
          due_date: orNull(v.due), start_date: orNull(v.start), project_id: orNull(v.project), labels: v.labels.split(",").map((l) => l.trim()).filter(Boolean),
        },
      })}>
      <Field label="Title" htmlFor="et-title"><Input id="et-title" required value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Assigned to" htmlFor="et-who"><PersonSelect id="et-who" value={v.assignee} onChange={(assignee) => setV({ ...v, assignee })} /></Field>
        <Field label="Priority" htmlFor="et-prio"><Select id="et-prio" value={v.priority} onChange={(e) => setV({ ...v, priority: e.target.value })}>{priorities.map((p) => <option key={p} value={p}>{p}</option>)}</Select></Field>
        <Field label="Starts" htmlFor="et-start"><Input id="et-start" type="date" value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} /></Field>
        <Field label="Due" htmlFor="et-due"><Input id="et-due" type="date" value={v.due} onChange={(e) => setV({ ...v, due: e.target.value })} /></Field>
        <Field label="Project" htmlFor="et-proj"><Select id="et-proj" value={v.project} onChange={(e) => setV({ ...v, project: e.target.value })}><option value="">None</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}</Select></Field>
        <Field label="Labels" htmlFor="et-labels" hint="Comma separated"><Input id="et-labels" value={v.labels} onChange={(e) => setV({ ...v, labels: e.target.value })} /></Field>
      </div>
      <Field label="Details" htmlFor="et-desc"><Textarea id="et-desc" rows={4} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></Field>
    </FormDialog>
  );
}
