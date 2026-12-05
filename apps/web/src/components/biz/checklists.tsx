"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { PersonSelect } from "@/components/biz/people";
import { FormDialog, keepOpen, orNull } from "@/components/forms/form-dialog";
import { Field, Input, Select } from "@/components/ui/input";
import { $api, fetchClient } from "@/lib/api/client";
import { today } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";

export const checklistCategories = ["onboarding", "offboarding", "operations", "quality", "safety", "administration", "sales", "other"] as const;
/** Categories anyone may start for themselves; the rest need workflows.manage. */
export const selfService = ["operations", "quality", "safety", "administration"];

/** Start a checklist from a template, optionally about an employee, project, customer or asset. */
export function StartRunDialog({ templateId, subject, onClose }: {
  templateId?: string; subject?: { type: "employee" | "project" | "customer" | "asset"; id: string; name: string }; onClose: () => void;
}) {
  const { businessID, path } = useBiz();
  const router = useRouter();
  const can = useCan();
  const manage = can("workflows.manage");
  const templates = ($api.useQuery("get", "/api/v1/businesses/{businessID}/workflow-templates", { params: { path } }).data?.data ?? [])
    .filter((t) => t.is_active && (manage || (selfService.includes(t.category) && !subject)));
  const [v, setV] = useState({ template: templateId ?? "", name: "", start: today(), owner: "" });
  const tpl = templates.find((t) => t.id === (v.template || templates[0]?.id));
  return (
    <FormDialog title="Start a checklist" description={subject ? `About ${subject.name}` : "Steps are assigned and dated from the template."} submitLabel="Start" success="Checklist started" onClose={onClose} disabled={!tpl}
      onSubmit={async () => {
        const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/workflow-runs", {
          params: { path },
          body: { template_id: tpl!.id, name: orNull(v.name), start_date: v.start, owner_user_id: orNull(v.owner), subject_type: subject?.type ?? null, subject_id: subject?.id ?? null },
        });
        if (data) {
            router.push(`/b/${businessID}/checklists/${data.id}`);
            return keepOpen;
          }
      }}>
      <Field label="Template" htmlFor="sr-tpl">
        <Select id="sr-tpl" value={tpl?.id ?? ""} onChange={(e) => setV({ ...v, template: e.target.value })}>
          {templates.length === 0 && <option value="">No templates you can start</option>}
          {templates.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.category}, {(t.steps ?? []).length} steps)</option>)}
        </Select>
      </Field>
      <Field label="Name" htmlFor="sr-name" hint="Leave empty to use the template name"><Input id="sr-name" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder={tpl?.name} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Start date" htmlFor="sr-start"><Input id="sr-start" type="date" value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} /></Field>
        {manage && <Field label="Owner" htmlFor="sr-owner"><PersonSelect id="sr-owner" value={v.owner} onChange={(owner) => setV({ ...v, owner })} none="Me" /></Field>}
      </div>
    </FormDialog>
  );
}
