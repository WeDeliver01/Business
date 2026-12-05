"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { PersonSelect } from "@/components/biz/people";
import { FormDialog, keepOpen, orNull } from "@/components/forms/form-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { addDays, date, money, parseCents, today } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";
import { useCustomers } from "@/lib/hooks/lookups";

export const leadSources = ["referral", "website", "walk_in", "phone", "social", "event", "repeat", "tender", "other"];
export const interactionKinds = ["call", "meeting", "email", "visit", "message", "note"] as const;

export function useStages() {
  const { path } = useBiz();
  return $api.useQuery("get", "/api/v1/businesses/{businessID}/pipeline-stages", { params: { path } }, { staleTime: 60_000 });
}

type Lead = Schemas["Lead"];

/** Capture or edit a lead. A lead needs a name and a way to reach them. */
export function LeadDialog({ lead, onClose }: { lead?: Lead; onClose: () => void }) {
  const { businessID, path } = useBiz();
  const router = useRouter();
  const stages = (useStages().data?.data ?? []).filter((s) => s.is_active && s.outcome === "open");
  const [v, setV] = useState({
    contact_name: lead?.contact_name ?? "", company: lead?.company ?? "", email: lead?.email ?? "", phone: lead?.phone ?? "",
    source: lead?.source ?? "", interest: lead?.interest ?? "", value: lead?.estimated_value_cents ? String(lead.estimated_value_cents / 100) : "",
    stage_id: lead?.stage_id ?? "", owner_user_id: lead?.owner_user_id ?? "", next_action: lead?.next_action ?? "",
    next_action_date: lead?.next_action_date ?? "", notes: lead?.notes ?? "",
  });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <FormDialog wide title={lead ? `Edit ${lead.number}` : "New lead"} submitLabel={lead ? "Save" : "Capture lead"} success={lead ? "Lead saved" : "Lead captured"} onClose={onClose}
      onSubmit={async () => {
        const body = {
          contact_name: v.contact_name, company: orNull(v.company), email: orNull(v.email), phone: orNull(v.phone), source: orNull(v.source),
          interest: orNull(v.interest), estimated_value_cents: v.value.trim() ? parseCents(v.value) : null, owner_user_id: orNull(v.owner_user_id),
          next_action: orNull(v.next_action), next_action_date: orNull(v.next_action_date), notes: orNull(v.notes),
          ...(lead ? {} : { stage_id: orNull(v.stage_id) }),
        };
        if (lead) {
          await fetchClient.PATCH("/api/v1/businesses/{businessID}/leads/{id}", { params: { path: { ...path, id: lead.id } }, body });
        } else {
          const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/leads", { params: { path }, body });
          if (data) {
            router.push(`/b/${businessID}/crm/leads/${data.id}`);
            return keepOpen;
          }
        }
      }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Contact name" htmlFor="ld-name"><Input id="ld-name" required value={v.contact_name} onChange={set("contact_name")} /></Field>
        <Field label="Company" htmlFor="ld-co"><Input id="ld-co" value={v.company} onChange={set("company")} /></Field>
        <Field label="Email" htmlFor="ld-email"><Input id="ld-email" type="email" value={v.email} onChange={set("email")} /></Field>
        <Field label="Phone" htmlFor="ld-phone" hint="An email or a phone number is needed"><Input id="ld-phone" type="tel" value={v.phone} onChange={set("phone")} /></Field>
        <Field label="Source" htmlFor="ld-src">
          <Select id="ld-src" value={v.source} onChange={set("source")}><option value="">Not recorded</option>{leadSources.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}</Select>
        </Field>
        <Field label="Estimated value (R)" htmlFor="ld-val"><Input id="ld-val" inputMode="decimal" value={v.value} onChange={set("value")} placeholder="0.00" /></Field>
        {!lead && (
          <Field label="Stage" htmlFor="ld-stage"><Select id="ld-stage" value={v.stage_id} onChange={set("stage_id")}><option value="">First stage</option>{stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        )}
        <Field label="Owner" htmlFor="ld-owner"><PersonSelect id="ld-owner" value={v.owner_user_id} onChange={(owner_user_id) => setV({ ...v, owner_user_id })} none="Me" /></Field>
        <Field label="Next step" htmlFor="ld-next"><Input id="ld-next" value={v.next_action} onChange={set("next_action")} placeholder="Call back with a quote" /></Field>
        <Field label="Next step date" htmlFor="ld-nextd"><Input id="ld-nextd" type="date" value={v.next_action_date} onChange={set("next_action_date")} /></Field>
      </div>
      <Field label="What they are interested in" htmlFor="ld-int"><Input id="ld-int" value={v.interest} onChange={set("interest")} /></Field>
      <Field label="Notes" htmlFor="ld-notes"><Textarea id="ld-notes" rows={2} value={v.notes} onChange={set("notes")} /></Field>
    </FormDialog>
  );
}

/** Log a call, meeting or note against a lead or customer, optionally with a follow-up task. */
export function InteractionDialog({ leadId, customerId, onClose }: { leadId?: string; customerId?: string; onClose: () => void }) {
  const { path } = useBiz();
  const [v, setV] = useState({ kind: "call", subject: "", body: "", occurred: "", follow: false, f_title: "", f_due: addDays(today(), 3), f_who: "" });
  return (
    <FormDialog title="Log an interaction" submitLabel="Log it" success="Interaction logged" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/interactions", {
        params: { path },
        body: {
          kind: v.kind, subject: v.subject, body: orNull(v.body), lead_id: leadId ?? null, customer_id: customerId ?? null,
          occurred_at: v.occurred ? new Date(v.occurred).toISOString() : null,
          follow_up: v.follow ? { title: v.f_title || `Follow up: ${v.subject}`, due_date: v.f_due, assignee_user_id: orNull(v.f_who) } : null,
        },
      })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Type" htmlFor="ix-kind"><Select id="ix-kind" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{interactionKinds.map((k) => <option key={k} value={k}>{k}</option>)}</Select></Field>
        <Field label="When" htmlFor="ix-at" hint="Leave empty for now"><Input id="ix-at" type="datetime-local" value={v.occurred} onChange={(e) => setV({ ...v, occurred: e.target.value })} /></Field>
      </div>
      <Field label="Subject" htmlFor="ix-subj"><Input id="ix-subj" required value={v.subject} onChange={(e) => setV({ ...v, subject: e.target.value })} /></Field>
      <Field label="What was said or agreed" htmlFor="ix-body"><Textarea id="ix-body" rows={3} value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} /></Field>
      <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={v.follow} onChange={(e) => setV({ ...v, follow: e.target.checked })} /> Create a follow-up task</label>
      {v.follow && (
        <div className="grid gap-4 rounded-lg border p-3 sm:grid-cols-3">
          <Field label="Task" htmlFor="ix-ft" className="sm:col-span-3"><Input id="ix-ft" value={v.f_title} placeholder={`Follow up: ${v.subject}`} onChange={(e) => setV({ ...v, f_title: e.target.value })} /></Field>
          <Field label="Due" htmlFor="ix-fd"><Input id="ix-fd" type="date" value={v.f_due} onChange={(e) => setV({ ...v, f_due: e.target.value })} /></Field>
          <Field label="Assign to" htmlFor="ix-fw" className="sm:col-span-2"><PersonSelect id="ix-fw" value={v.f_who} onChange={(f_who) => setV({ ...v, f_who })} none="Me" /></Field>
        </div>
      )}
    </FormDialog>
  );
}

/**
 * Convert a won lead into a customer. Likely duplicates (same email, phone or name) are shown
 * first, so the lead can be linked to an existing customer instead of creating a second one.
 */
export function ConvertDialog({ lead, onClose }: { lead: Lead; onClose: () => void }) {
  const { path } = useBiz();
  const customers = useCustomers().data?.data ?? [];
  const dupes = $api.useQuery("get", "/api/v1/businesses/{businessID}/crm/duplicates", {
    params: { path, query: { email: lead.email ?? undefined, phone: lead.phone ?? undefined, name: lead.company || lead.contact_name } },
  });
  const matches = (dupes.data?.customers ?? []);
  const [choice, setChoice] = useState<string>("");
  const [name, setName] = useState(lead.company || lead.contact_name);
  const picked = choice || (matches[0]?.id ?? "new");
  return (
    <FormDialog title={`Convert ${lead.number} to a customer`} submitLabel="Convert" success="Lead converted" onClose={onClose}
      description="The lead moves to Won. Its tasks and interactions move to the customer, who is then visible in Finance for invoicing."
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/leads/{id}/convert", {
        params: { path: { ...path, id: lead.id } },
        body: picked === "new" ? { customer_name: name, ignore_duplicates: matches.length > 0 } : { customer_id: picked },
      })}>
      {matches.length > 0 && (
        <div className="rounded-lg border border-warning-wash bg-warning-wash/50 p-3 text-sm">
          <p className="font-semibold text-warning">Possible existing customer</p>
          <ul className="mt-2 grid gap-1.5">
            {matches.map((m) => (
              <li key={m.id}>
                <label className="flex items-start gap-2">
                  <input type="radio" name="cv" checked={picked === m.id} onChange={() => setChoice(m.id)} className="mt-1" />
                  <span><span className="font-medium">{m.name}</span> <span className="text-muted-foreground">({m.reason}{m.email ? `, ${m.email}` : ""})</span></span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}
      <label className="flex items-center gap-2 text-sm"><input type="radio" name="cv" checked={picked === "new"} onChange={() => setChoice("new")} /> Create a new customer</label>
      {picked === "new" && <Field label="Customer name" htmlFor="cv-name"><Input id="cv-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>}
      {matches.length === 0 && (
        <Field label="Or link to an existing customer" htmlFor="cv-existing">
          <Select id="cv-existing" value={choice === "new" ? "" : choice} onChange={(e) => setChoice(e.target.value || "new")}>
            <option value="">No, create a new one</option>
            {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
      )}
    </FormDialog>
  );
}

/** Lead value and age as one line, for cards. */
export function leadLine(l: Lead): string {
  const parts = [l.company, l.estimated_value_cents ? money(l.estimated_value_cents, { whole: true }) : null, l.next_action_date ? `next ${date(l.next_action_date)}` : null];
  return parts.filter(Boolean).join(" · ");
}
