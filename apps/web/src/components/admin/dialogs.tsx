"use client";
import { useState } from "react";
import { planLabel, plans } from "@/components/admin/shell";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { fetchClient, type Schemas } from "@/lib/api/client";
import { addMonths, addDays, date, money, parseCents, today } from "@/lib/format";

type Biz = Schemas["BusinessDetail"];
const path = (b: Biz) => ({ params: { path: { businessID: b.id } } });

/** Day after an ISO timestamp's local date, as the server counts it (South African time). */
function dayAfter(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 2 * 3600 * 1000);
  return addDays(d.toISOString().slice(0, 10), 1);
}

/** Where the months of a new payment begin; mirrors the API so the dialog can say what it covers. */
function periodStart(b: Biz): string {
  if ((b.status === "active" || b.status === "past_due") && b.current_period_end) return dayAfter(b.current_period_end);
  if (b.status === "trialing" && b.trial_ends_at && new Date(b.trial_ends_at) > new Date()) return dayAfter(b.trial_ends_at);
  return today();
}

export function PaymentDialog({ b, onClose }: { b: Biz; onClose: () => void }) {
  const [months, setMonths] = useState(1);
  const [amount, setAmount] = useState((b.monthly_fee_cents / 100).toFixed(2));
  const [v, setV] = useState({ paid_on: today(), method: "eft", reference: b.payment_reference, note: "" });
  const cents = parseCents(amount);
  const start = periodStart(b);
  const end = addDays(addMonths(start, months), -1);
  const expected = b.monthly_fee_cents * months;
  return (
    <FormDialog title="Record a payment" description={`${b.name}, reference ${b.payment_reference}`} submitLabel="Record payment" success="Payment recorded and receipt emailed"
      onClose={onClose} disabled={!cents || cents <= 0}
      onSubmit={() => fetchClient.POST("/api/v1/admin/businesses/{businessID}/payments", { ...path(b), body: {
        amount_cents: cents ?? 0, months, paid_on: v.paid_on, method: v.method, reference: orNull(v.reference), note: orNull(v.note) } })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Months paid for" htmlFor="pay-months">
          <Select id="pay-months" value={months} onChange={(e) => { const m = Number(e.target.value); setMonths(m); setAmount(((b.monthly_fee_cents * m) / 100).toFixed(2)); }}>
            {[1, 2, 3, 6, 12].map((m) => <option key={m} value={m}>{m} {m === 1 ? "month" : "months"}</option>)}
          </Select>
        </Field>
        <Field label="Amount received (R)" htmlFor="pay-amount" hint={cents !== null && cents !== expected ? `${planLabel[b.plan]} for ${months} ${months === 1 ? "month" : "months"} is ${money(expected)}` : undefined}>
          <Input id="pay-amount" inputMode="decimal" className="tabular" value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Paid on" htmlFor="pay-date"><Input id="pay-date" type="date" max={today()} value={v.paid_on} onChange={(e) => setV({ ...v, paid_on: e.target.value })} /></Field>
        <Field label="Method" htmlFor="pay-method">
          <Select id="pay-method" value={v.method} onChange={(e) => setV({ ...v, method: e.target.value })}>
            <option value="eft">EFT</option><option value="card">Card</option><option value="cash">Cash</option><option value="other">Other</option>
          </Select>
        </Field>
      </div>
      <Field label="Reference on the statement" htmlFor="pay-ref"><Input id="pay-ref" value={v.reference} onChange={(e) => setV({ ...v, reference: e.target.value })} /></Field>
      <Field label="Note" htmlFor="pay-note"><Input id="pay-note" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} /></Field>
      <p className="rounded-lg bg-muted px-4 py-3 text-sm">Covers <span className="font-semibold">{date(start)}</span> to <span className="font-semibold">{date(end)}</span>. The plan becomes active and the owner gets a receipt by email.</p>
    </FormDialog>
  );
}

const dateOnly = (iso: string | null | undefined) => (iso ? new Date(new Date(iso).getTime() + 2 * 3600 * 1000).toISOString().slice(0, 10) : "");

export function PlanDialog({ b, onClose }: { b: Biz; onClose: () => void }) {
  const [v, setV] = useState({ plan: b.plan, status: b.status, trial: dateOnly(b.trial_ends_at), period: dateOnly(b.current_period_end) });
  return (
    <FormDialog title="Change plan or status" description="For corrections and agreed changes. Payments extend the paid period on their own." success="Subscription updated" onClose={onClose}
      onSubmit={() => fetchClient.PATCH("/api/v1/admin/businesses/{businessID}/subscription", { ...path(b), body: {
        plan: v.plan !== b.plan ? v.plan : null, status: v.status !== b.status ? v.status : null,
        trial_ends_at: v.trial && v.trial !== dateOnly(b.trial_ends_at) ? v.trial : null,
        current_period_end: v.period && v.period !== dateOnly(b.current_period_end) ? v.period : null } })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Plan" htmlFor="sub-plan">
          <Select id="sub-plan" value={v.plan} onChange={(e) => setV({ ...v, plan: e.target.value })}>
            {plans.map((p) => <option key={p} value={p}>{planLabel[p]}</option>)}
          </Select>
        </Field>
        <Field label="Status" htmlFor="sub-status">
          <Select id="sub-status" value={v.status} onChange={(e) => setV({ ...v, status: e.target.value })}>
            <option value="trialing">On trial</option><option value="active">Active</option><option value="past_due">Overdue</option><option value="cancelled">Cancelled</option>
          </Select>
        </Field>
        <Field label="Trial ends" htmlFor="sub-trial"><Input id="sub-trial" type="date" value={v.trial} onChange={(e) => setV({ ...v, trial: e.target.value })} /></Field>
        <Field label="Paid up to" htmlFor="sub-period"><Input id="sub-period" type="date" value={v.period} onChange={(e) => setV({ ...v, period: e.target.value })} /></Field>
      </div>
    </FormDialog>
  );
}

export function SuspendDialog({ b, onClose }: { b: Biz; onClose: () => void }) {
  const [reason, setReason] = useState(b.status === "past_due" ? "Subscription unpaid" : "");
  return (
    <FormDialog title={`Suspend ${b.name}`} submitLabel="Suspend" success="Business suspended" onClose={onClose} disabled={!reason.trim()}
      description="Its people can still sign in and see how to pay, but cannot open or change anything else until you reactivate it. Nothing is deleted."
      onSubmit={() => fetchClient.POST("/api/v1/admin/businesses/{businessID}/suspend", { ...path(b), body: { reason } })}>
      <Field label="Reason, shown to the business" htmlFor="sus-reason"><Textarea id="sus-reason" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </FormDialog>
  );
}

export function ReactivateDialog({ b, onClose }: { b: Biz; onClose: () => void }) {
  return (
    <FormDialog title={`Reactivate ${b.name}`} submitLabel="Reactivate" success="Business reactivated" onClose={onClose}
      description="Its people get their access back straight away. Record any payment first so the plan shows as paid."
      onSubmit={() => fetchClient.POST("/api/v1/admin/businesses/{businessID}/reactivate", path(b))}>
      <span />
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
