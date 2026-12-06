"use client";
import { useState } from "react";
import { FormDialog } from "@/components/forms/form-dialog";
import { Field, Input, Select } from "@/components/ui/input";
import { fetchClient, type Schemas } from "@/lib/api/client";
import { addDays, date, today } from "@/lib/format";

type Biz = Schemas["BusinessDetail"];
const path = (b: Biz) => ({ params: { path: { businessID: b.id } } });

/** A local date (South African time) of an ISO timestamp. */
const dateOnly = (iso: string | null | undefined) => (iso ? new Date(new Date(iso).getTime() + 2 * 3600 * 1000).toISOString().slice(0, 10) : "");

export function TrialDialog({ u, onClose }: { u: Schemas["UserDetail"]; onClose: () => void }) {
  const current = dateOnly(u.trial_ends_at);
  const [v, setV] = useState(current > today() ? addDays(current, 14) : addDays(today(), 14));
  return (
    <FormDialog title={`More trial time for ${u.full_name}`} submitLabel="Set trial end" success="Trial changed" onClose={onClose} disabled={!v || v <= today()}
      description={`The trial runs to the end of the day you pick, and every business ${u.full_name} owns has full access until then. A payment later still adds its month after the trial.`}
      onSubmit={() => fetchClient.POST("/api/v1/admin/users/{userID}/trial", { params: { path: { userID: u.id } }, body: { trial_ends_at: v } })}>
      <Field label="Trial ends" htmlFor="trial-end" hint={current ? `Now ${date(current)}` : undefined}>
        <Input id="trial-end" type="date" min={addDays(today(), 1)} value={v} onChange={(e) => setV(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

const roles = ["owner", "administrator", "manager", "finance_manager", "accountant", "sales", "operations", "procurement_manager", "employee", "viewer"];
const roleLabel = (r: string) => r.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

export function AddMemberDialog({ b, onClose }: { b: Biz; onClose: () => void }) {
  const [v, setV] = useState({ email: "", role: "owner" });
  return (
    <FormDialog title="Give someone access" success="Done" onClose={onClose} disabled={!v.email.includes("@")}
      description="Someone with an account is added straight away. Anyone else gets an invitation by email, valid for 7 days."
      onSubmit={() => fetchClient.POST("/api/v1/admin/businesses/{businessID}/members", { ...path(b), body: v })}>
      <Field label="Email" htmlFor="mem-email"><Input id="mem-email" type="email" required value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></Field>
      <Field label="Role" htmlFor="mem-role">
        <Select id="mem-role" value={v.role} onChange={(e) => setV({ ...v, role: e.target.value })}>{roles.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}</Select>
      </Field>
    </FormDialog>
  );
}

export function MemberDialog({ b, m, onClose }: { b: Biz; m: Schemas["ConsoleMember"]; onClose: () => void }) {
  const [v, setV] = useState({ role: m.role, status: m.status });
  return (
    <FormDialog title={`Access for ${m.full_name}`} description={m.email} success="Access updated" onClose={onClose}
      onSubmit={() => fetchClient.PATCH("/api/v1/admin/businesses/{businessID}/members/{userID}", { params: { path: { businessID: b.id, userID: m.user_id } },
        body: { role: v.role !== m.role ? v.role : null, status: v.status !== m.status ? v.status : null } })}>
      <Field label="Role" htmlFor="mu-role">
        <Select id="mu-role" value={v.role} onChange={(e) => setV({ ...v, role: e.target.value })}>{roles.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}</Select>
      </Field>
      <Field label="Access" htmlFor="mu-status" hint="Suspending one person keeps their history; they cannot open this business until restored.">
        <Select id="mu-status" value={v.status} onChange={(e) => setV({ ...v, status: e.target.value })}><option value="active">Active</option><option value="suspended">Suspended</option></Select>
      </Field>
    </FormDialog>
  );
}

export { roleLabel };
