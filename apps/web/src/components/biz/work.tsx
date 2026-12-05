"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Check, CheckSquare } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { PersonSelect } from "@/components/biz/people";
import { FormDialog, keepOpen, orNull } from "@/components/forms/form-dialog";
import { StatusBadge } from "@/components/ui/badge";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

export const priorities = ["urgent", "high", "normal", "low"] as const;
export const taskStatuses = ["todo", "in_progress", "blocked", "done", "cancelled"] as const;
export const statusLabel: Record<string, string> = { todo: "To do", in_progress: "In progress", blocked: "Blocked", done: "Done", cancelled: "Cancelled" };

export function useWorkProjects() {
  const { path } = useBiz();
  return $api.useQuery("get", "/api/v1/businesses/{businessID}/work/projects", { params: { path } }, { staleTime: 60_000 });
}

/** Create a task, optionally already linked to a project, customer or lead. */
export function TaskDialog({ onClose, projectId, customerId, leadId, milestoneId, navigate = true }: {
  onClose: () => void; projectId?: string; customerId?: string; leadId?: string; milestoneId?: string; navigate?: boolean;
}) {
  const { businessID, path } = useBiz();
  const router = useRouter();
  const can = useCan();
  const projects = useWorkProjects().data?.data ?? [];
  const [v, setV] = useState({ title: "", description: "", priority: "normal", assignee: "", due: "", project: projectId ?? "", labels: "", checklist: "" });
  return (
    <FormDialog wide title="New task" submitLabel="Create task" success="Task created" onClose={onClose}
      onSubmit={async () => {
        const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/tasks", {
          params: { path },
          body: {
            title: v.title, description: orNull(v.description), priority: v.priority, assignee_user_id: orNull(v.assignee), unassign: v.assignee === "" && can("work.manage"),
            due_date: orNull(v.due), project_id: orNull(v.project), milestone_id: milestoneId ?? null, customer_id: customerId ?? null, lead_id: leadId ?? null,
            labels: v.labels.split(",").map((l) => l.trim()).filter(Boolean), checklist: v.checklist.split("\n").map((l) => l.trim()).filter(Boolean),
          },
        });
        if (data && navigate) {
            router.push(`/b/${businessID}/work/tasks/${data.id}`);
            return keepOpen;
          }
      }}>
      <Field label="What needs doing" htmlFor="tk-title"><Input id="tk-title" required value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Assign to" htmlFor="tk-who">
          <PersonSelect id="tk-who" value={v.assignee} onChange={(assignee) => setV({ ...v, assignee })} none={can("work.manage") ? "Unassigned" : "Me"} />
        </Field>
        <Field label="Due" htmlFor="tk-due"><Input id="tk-due" type="date" value={v.due} onChange={(e) => setV({ ...v, due: e.target.value })} /></Field>
        <Field label="Priority" htmlFor="tk-prio"><Select id="tk-prio" value={v.priority} onChange={(e) => setV({ ...v, priority: e.target.value })}>{priorities.map((p) => <option key={p} value={p}>{p}</option>)}</Select></Field>
      </div>
      {!projectId && (
        <Field label="Project" htmlFor="tk-proj"><Select id="tk-proj" value={v.project} onChange={(e) => setV({ ...v, project: e.target.value })}><option value="">None</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.code ? `${p.code} ` : ""}{p.name}</option>)}</Select></Field>
      )}
      <Field label="Details" htmlFor="tk-desc"><Textarea id="tk-desc" rows={3} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Checklist" htmlFor="tk-check" hint="One item per line"><Textarea id="tk-check" rows={3} value={v.checklist} onChange={(e) => setV({ ...v, checklist: e.target.value })} /></Field>
        <Field label="Labels" htmlFor="tk-labels" hint="Comma separated"><Input id="tk-labels" value={v.labels} onChange={(e) => setV({ ...v, labels: e.target.value })} /></Field>
      </div>
    </FormDialog>
  );
}

/** A compact list of tasks with a one-click complete, for record profiles. */
export function TaskList({ tasks, empty = "No open tasks." }: { tasks: Schemas["Task"][]; empty?: string }) {
  const { businessID, path } = useBiz();
  const qc = useQueryClient();
  const t = today();
  if (tasks.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return (
    <ul className="grid gap-1">
      {tasks.map((k) => {
        const closed = k.status === "done" || k.status === "cancelled";
        return (
          <li key={k.id} className="-mx-2 flex items-center gap-3 rounded-md px-2 py-1.5 hover:bg-muted/60">
            <button type="button" aria-label={closed ? `${k.title} is ${k.status}` : `Complete ${k.title}`} disabled={closed}
              className={cn("grid size-5 shrink-0 place-items-center rounded border", closed ? "border-good bg-good text-white" : "hover:border-foreground")}
              onClick={async () => {
                try {
                  await fetchClient.POST("/api/v1/businesses/{businessID}/tasks/{id}/complete", { params: { path: { ...path, id: k.id } } });
                  toast.success("Task completed");
                  qc.invalidateQueries();
                } catch (e) { applyApiError(e); }
              }}>
              {closed && <Check className="size-3.5" />}
            </button>
            <Link href={`/b/${businessID}/work/tasks/${k.id}`} className={cn("min-w-0 flex-1 truncate text-sm hover:underline", closed && "text-muted-foreground line-through")}>{k.title}</Link>
            {k.status === "blocked" && <StatusBadge status="blocked" />}
            <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{k.assignee_name ?? "Unassigned"}</span>
            <span className={cn("w-24 shrink-0 text-right text-xs tabular", k.due_date && k.due_date < t && !closed ? "font-semibold text-critical" : "text-muted-foreground")}>{k.due_date ? date(k.due_date) : ""}</span>
          </li>
        );
      })}
    </ul>
  );
}

export const TaskIcon = CheckSquare;

/** Create or edit a delivery project. Budgets are a Finance matter and need operations.manage. */
export function ProjectDialog({ project, onClose }: { project?: Schemas["ProjectDetail"]; onClose: () => void }) {
  const { businessID, path } = useBiz();
  const router = useRouter();
  const can = useCan();
  const customers = $api.useQuery("get", "/api/v1/businesses/{businessID}/customers", { params: { path } }, { staleTime: 60_000 }).data?.data ?? [];
  const budgets = can("operations.manage");
  const [v, setV] = useState({
    name: project?.name ?? "", code: project?.code ?? "", description: project?.description ?? "", customer: project?.customer_id ?? "",
    owner: project?.owner_user_id ?? "", start: project?.start_date ?? "", end: project?.end_date ?? "", status: project?.status ?? "planned",
    rev: project?.finance?.budget_revenue_cents != null ? String(project.finance.budget_revenue_cents / 100) : "",
    cost: project?.finance?.budget_cost_cents != null ? String(project.finance.budget_cost_cents / 100) : "",
  });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const cents = (s: string) => (s.trim() ? Math.round(Number(s.replace(/[\s,]/g, "")) * 100) : null);
  return (
    <FormDialog wide title={project ? `Edit ${project.name}` : "New project"} submitLabel={project ? "Save" : "Create project"} success={project ? "Project saved" : "Project created"} onClose={onClose}
      onSubmit={async () => {
        const body = {
          name: v.name, code: orNull(v.code), description: v.description, customer_id: orNull(v.customer), owner_user_id: orNull(v.owner),
          start_date: orNull(v.start), end_date: orNull(v.end), status: v.status,
          ...(budgets ? { budget_revenue_cents: cents(v.rev), budget_cost_cents: cents(v.cost) } : {}),
        };
        if (project) {
          await fetchClient.PATCH("/api/v1/businesses/{businessID}/work/projects/{id}", { params: { path: { ...path, id: project.id } }, body });
        } else {
          const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/work/projects", { params: { path }, body });
          if (data) {
            router.push(`/b/${businessID}/work/projects/${data.id}`);
            return keepOpen;
          }
        }
      }}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Name" htmlFor="pj-name" className="sm:col-span-2"><Input id="pj-name" required value={v.name} onChange={set("name")} /></Field>
        <Field label="Code" htmlFor="pj-code" hint="Leave empty to number it"><Input id="pj-code" value={v.code} onChange={set("code")} /></Field>
        <Field label="Customer" htmlFor="pj-cust"><Select id="pj-cust" value={v.customer} onChange={set("customer")}><option value="">Internal</option>{customers.filter((c) => c.is_active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Project lead" htmlFor="pj-owner"><PersonSelect id="pj-owner" value={v.owner} onChange={(owner) => setV({ ...v, owner })} none="Me" /></Field>
        <Field label="Status" htmlFor="pj-status"><Select id="pj-status" value={v.status} onChange={set("status")}>{projectStatuses.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}</Select></Field>
        <Field label="Start" htmlFor="pj-start"><Input id="pj-start" type="date" value={v.start} onChange={set("start")} /></Field>
        <Field label="End" htmlFor="pj-end"><Input id="pj-end" type="date" value={v.end} onChange={set("end")} /></Field>
      </div>
      <Field label="Scope" htmlFor="pj-desc"><Textarea id="pj-desc" rows={3} value={v.description} onChange={set("description")} /></Field>
      {budgets && (
        <div className="grid gap-4 rounded-lg border p-3 sm:grid-cols-2">
          <p className="text-sm text-muted-foreground sm:col-span-2">Budgets are compared with posted revenue and cost in Finance.</p>
          <Field label="Revenue budget (R)" htmlFor="pj-rev"><Input id="pj-rev" inputMode="decimal" value={v.rev} onChange={set("rev")} /></Field>
          <Field label="Cost budget (R)" htmlFor="pj-cost"><Input id="pj-cost" inputMode="decimal" value={v.cost} onChange={set("cost")} /></Field>
        </div>
      )}
    </FormDialog>
  );
}

export const projectStatuses = ["planned", "active", "on_hold", "completed", "cancelled"] as const;
