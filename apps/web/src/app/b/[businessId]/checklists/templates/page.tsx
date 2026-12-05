"use client";
import { ArrowDown, ArrowUp, Pencil, Play, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { StartRunDialog, checklistCategories, selfService } from "@/components/biz/checklists";
import { usePeople } from "@/components/biz/people";
import { ChecklistsNav } from "@/components/docs/navs";
import { FormDialog } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { useBiz, useCan } from "@/lib/hooks/business";

const assignLabels: Record<string, string> = { owner: "Checklist owner", starter: "Whoever starts it", subject: "The person it is about", unassigned: "Unassigned" };

export default function TemplatesPage() {
  const { path } = useBiz();
  const can = useCan();
  const manage = can("workflows.manage");
  const people = usePeople();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/workflow-templates", { params: { path, query: { include_archived: manage ? "true" : undefined } } });
  const [editing, setEditing] = useState<Schemas["Template"] | "new" | null>(null);
  const [starting, setStarting] = useState<string | null>(null);
  const rows = q.data?.data ?? [];
  const who = (a: string) => assignLabels[a] ?? people.find((p) => p.id === a)?.name ?? "A member";
  return (
    <>
      <PageHeader eyebrow="Work" title="Checklist templates" description="The standard way to do a recurring job. Each step has a default owner and a number of days after the start."
        actions={manage && <Button onClick={() => setEditing("new")}><Plus /> New template</Button>} />
      <ChecklistsNav />
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-48" /> : rows.length === 0 ? <Card><Empty title="No templates yet" body="Create one for onboarding, a site inspection or a month-end routine." /></Card> : (
        <div className="grid gap-4 lg:grid-cols-2">
          {rows.map((t) => (
            <Card key={t.id} id={t.id}>
              <CardContent className="p-5">
                <div className="mb-3 flex items-start justify-between gap-3">
                  <div>
                    <h2 className="font-semibold">{t.name}{!t.is_active && <Badge className="ml-2">archived</Badge>}</h2>
                    <p className="text-xs text-muted-foreground">{t.category} · {t.run_count} runs, {t.active_runs} active</p>
                  </div>
                  <div className="flex gap-1">
                    {t.is_active && (manage || selfService.includes(t.category)) && <Button size="sm" variant="secondary" onClick={() => setStarting(t.id)}><Play /> Start</Button>}
                    {manage && <Button size="sm" variant="ghost" aria-label={`Edit ${t.name}`} onClick={() => setEditing(t)}><Pencil /></Button>}
                  </div>
                </div>
                {t.description && <p className="mb-3 text-sm text-muted-foreground">{t.description}</p>}
                <ol className="grid gap-1.5 text-sm">
                  {(t.steps ?? []).map((s, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="w-5 shrink-0 text-right text-muted-foreground tabular">{i + 1}.</span>
                      <span className="flex-1">{s.title}{s.requires_evidence && <Badge className="ml-2">note required</Badge>}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{who(s.assign_to)}, day {s.offset_days}</span>
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {editing && <TemplateDialog template={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
      {starting && <StartRunDialog templateId={starting} onClose={() => setStarting(null)} />}
    </>
  );
}

type StepRow = { title: string; description: string; assign_to: string; offset_days: string; requires_evidence: boolean };

function TemplateDialog({ template, onClose }: { template?: Schemas["Template"]; onClose: () => void }) {
  const { path } = useBiz();
  const people = usePeople();
  const [v, setV] = useState({ name: template?.name ?? "", category: template?.category ?? "operations", description: template?.description ?? "", active: template?.is_active ?? true });
  const blank: StepRow = { title: "", description: "", assign_to: "owner", offset_days: "0", requires_evidence: false };
  const [steps, setSteps] = useState<StepRow[]>(() => {
    const rows = (template?.steps ?? []).map((s) => ({ title: s.title, description: s.description ?? "", assign_to: s.assign_to, offset_days: String(s.offset_days), requires_evidence: s.requires_evidence }));
    return rows.length ? rows : [{ ...blank }];
  });
  const put = (i: number, patch: Partial<StepRow>) => setSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const swap = (i: number, j: number) => setSteps(steps.map((s, k) => (k === i ? steps[j]! : k === j ? steps[i]! : s)));
  const shown = steps;
  return (
    <FormDialog wide title={template ? `Edit ${template.name}` : "New checklist template"} description="Changes apply to checklists started from now on." submitLabel="Save template" success="Template saved" onClose={onClose}
      onSubmit={() => {
        const body = {
          name: v.name, category: v.category, description: v.description,
          steps: shown.filter((s) => s.title.trim()).map((s) => ({ title: s.title, description: s.description, assign_to: s.assign_to, offset_days: Number(s.offset_days) || 0, requires_evidence: s.requires_evidence })),
        };
        return template
          ? fetchClient.PATCH("/api/v1/businesses/{businessID}/workflow-templates/{id}", { params: { path: { ...path, id: template.id } }, body: { ...body, is_active: v.active } })
          : fetchClient.POST("/api/v1/businesses/{businessID}/workflow-templates", { params: { path }, body });
      }}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Name" htmlFor="tp-name" className="sm:col-span-2"><Input id="tp-name" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
        <Field label="Category" htmlFor="tp-cat"><Select id="tp-cat" value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>{checklistCategories.map((c) => <option key={c} value={c}>{c}</option>)}</Select></Field>
      </div>
      <Field label="Purpose" htmlFor="tp-desc"><Textarea id="tp-desc" rows={2} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></Field>
      <fieldset className="grid gap-3">
        <legend className="mb-2 text-sm font-semibold">Steps</legend>
        {shown.map((s, i) => (
          <div key={i} className="grid gap-2 rounded-lg border p-3 sm:grid-cols-12">
            <Input aria-label={`Step ${i + 1} title`} className="sm:col-span-5" placeholder={`Step ${i + 1}`} value={s.title} onChange={(e) => put(i, { title: e.target.value })} />
            <Select aria-label={`Step ${i + 1} owner`} className="sm:col-span-3" value={s.assign_to} onChange={(e) => put(i, { assign_to: e.target.value })}>
              {Object.entries(assignLabels).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
            <Input aria-label={`Step ${i + 1} days after start`} className="sm:col-span-2" inputMode="numeric" value={s.offset_days} onChange={(e) => put(i, { offset_days: e.target.value })} title="Days after start" />
            <div className="flex items-center justify-end gap-1 sm:col-span-2">
              <Button type="button" size="sm" variant="ghost" aria-label="Move up" disabled={i === 0} onClick={() => swap(i, i - 1)}><ArrowUp /></Button>
              <Button type="button" size="sm" variant="ghost" aria-label="Move down" disabled={i === shown.length - 1} onClick={() => swap(i, i + 1)}><ArrowDown /></Button>
              <Button type="button" size="sm" variant="ghost" aria-label="Remove step" onClick={() => setSteps(steps.filter((_, j) => j !== i))}><Trash2 /></Button>
            </div>
            <Input aria-label={`Step ${i + 1} guidance`} className="sm:col-span-9" placeholder="Guidance (optional)" value={s.description} onChange={(e) => put(i, { description: e.target.value })} />
            <label className="flex items-center gap-2 text-xs sm:col-span-3"><input type="checkbox" checked={s.requires_evidence} onChange={(e) => put(i, { requires_evidence: e.target.checked })} /> Needs a note</label>
          </div>
        ))}
        <Button type="button" variant="secondary" size="sm" className="justify-self-start" onClick={() => setSteps([...shown, blank])}><Plus /> Add step</Button>
      </fieldset>
      {template && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} /> Active</label>}
    </FormDialog>
  );
}
