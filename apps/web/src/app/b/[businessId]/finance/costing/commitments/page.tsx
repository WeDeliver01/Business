"use client";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarClock, Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { OperationsNav } from "@/components/docs/navs";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date, money, parseCents, titleCase, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useAccounts, useCustomers, useSuppliers } from "@/lib/hooks/lookups";
import { cn } from "@/lib/utils";

type Recurring = Schemas["Recurring"];

export default function CommitmentsPage() {
  const { path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/recurring-commitments", { params: { path } });
  const [editing, setEditing] = useState<Recurring | "new" | null>(null);
  const rows = q.data?.data ?? [];
  const active = rows.filter((r) => r.is_active);
  const monthlyIn = active.filter((r) => r.direction === "inflow").reduce((s, r) => s + r.monthly_equivalent_cents, 0);
  const monthlyOut = active.filter((r) => r.direction === "outflow").reduce((s, r) => s + r.monthly_equivalent_cents, 0);
  const manage = can("forecasts.manage");

  async function toggle(r: Recurring) {
    try {
      await fetchClient.PATCH("/api/v1/businesses/{businessID}/recurring-commitments/{id}", { params: { path: { ...path, id: r.id } }, body: { is_active: !r.is_active } });
      toast.success(r.is_active ? "Paused" : "Resumed");
      qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    }
  }

  return (
    <>
      <PageHeader title="Operations" description="Rent, salaries, subscriptions, retainers: known future cash that the forecast schedules on its due dates."
        actions={manage && <Button onClick={() => setEditing("new")}><Plus /> New commitment</Button>} />
      <OperationsNav />
      {active.length > 0 && (
        <dl className="mb-4 grid grid-cols-3 gap-4 rounded-xl border bg-card p-5 shadow-ambient">
          <div><dt className="text-xs text-muted-foreground">Monthly in</dt><dd className="tabular mt-1 text-lg font-semibold text-good">{money(monthlyIn)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Monthly out</dt><dd className="tabular mt-1 text-lg font-semibold">{money(monthlyOut)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Net committed</dt><dd className={cn("tabular mt-1 text-lg font-semibold", monthlyIn - monthlyOut < 0 && "text-critical")}>{money(monthlyIn - monthlyOut)}</dd></div>
        </dl>
      )}
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty icon={CalendarClock} title="No recurring commitments" body="Add rent, payroll and subscriptions so the cash forecast includes them." /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Name</TH><TH>Direction</TH><TH>Frequency</TH><TH>Next</TH><TH numeric>Amount</TH><TH numeric>Per month</TH>{manage && <TH className="w-px"><span className="sr-only">Actions</span></TH>}</TR></THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id} className={cn(!r.is_active && "opacity-60")}>
                  <TD className="font-medium">{r.name}{!r.is_active && <Badge className="ml-2">paused</Badge>}{r.end_date && <span className="block text-xs font-normal text-muted-foreground">Ends {date(r.end_date)}</span>}</TD>
                  <TD><Badge tone={r.direction === "inflow" ? "good" : "neutral"}>{r.direction === "inflow" ? "money in" : "money out"}</Badge></TD>
                  <TD className="text-muted-foreground">{titleCase(r.frequency)}</TD>
                  <TD className="whitespace-nowrap">{date(r.next_date)}</TD>
                  <TD numeric>{money(r.amount_cents)}</TD>
                  <TD numeric className="font-medium">{money(r.monthly_equivalent_cents)}</TD>
                  {manage && (
                    <TD className="whitespace-nowrap text-right">
                      <Button size="icon" variant="ghost" aria-label={`Edit ${r.name}`} onClick={() => setEditing(r)}><Pencil /></Button>
                      <Button size="sm" variant="ghost" onClick={() => toggle(r)}>{r.is_active ? "Pause" : "Resume"}</Button>
                    </TD>
                  )}
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {editing && <CommitmentDialog item={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function CommitmentDialog({ item, onClose }: { item: Recurring | null; onClose: () => void }) {
  const { path } = useBiz();
  const accounts = (useAccounts().data?.data ?? []).filter((a) => a.is_active && (a.type === "expense" || a.type === "revenue" || a.type === "liability"));
  const customers = useCustomers().data?.data ?? [];
  const suppliers = useSuppliers().data?.data ?? [];
  const [v, setV] = useState({
    name: item?.name ?? "", direction: item?.direction ?? "outflow", frequency: item?.frequency ?? "monthly", amount: item ? (item.amount_cents / 100).toFixed(2) : "",
    next_date: item?.next_date ?? today(), end_date: item?.end_date ?? "", account_id: item?.account_id ?? "", customer_id: item?.customer_id ?? "", supplier_id: item?.supplier_id ?? "",
  });
  const cents = parseCents(v.amount);
  const inflow = v.direction === "inflow";
  const body = {
    name: v.name, direction: v.direction, frequency: v.frequency, amount_cents: cents, next_date: v.next_date, end_date: orNull(v.end_date), account_id: orNull(v.account_id),
    customer_id: inflow ? orNull(v.customer_id) : null, supplier_id: inflow ? null : orNull(v.supplier_id),
  };
  return (
    <FormDialog title={item ? `Edit ${item.name}` : "New recurring commitment"} success="Saved" onClose={onClose} disabled={!cents || cents <= 0}
      onSubmit={() => item
        ? fetchClient.PATCH("/api/v1/businesses/{businessID}/recurring-commitments/{id}", { params: { path: { ...path, id: item.id } }, body })
        : fetchClient.POST("/api/v1/businesses/{businessID}/recurring-commitments", { params: { path }, body })}>
      <Field label="Name" htmlFor="rc-name"><Input id="rc-name" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="Kitchen rent" /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Direction" htmlFor="rc-dir"><Select id="rc-dir" value={v.direction} onChange={(e) => setV({ ...v, direction: e.target.value })}><option value="outflow">Money out</option><option value="inflow">Money in</option></Select></Field>
        <Field label="Frequency" htmlFor="rc-freq"><Select id="rc-freq" value={v.frequency} onChange={(e) => setV({ ...v, frequency: e.target.value })}>{["weekly", "monthly", "quarterly", "annually"].map((f) => <option key={f} value={f}>{titleCase(f)}</option>)}</Select></Field>
        <Field label="Amount each time" htmlFor="rc-amt" hint="Including VAT, as it leaves the bank"><Input id="rc-amt" inputMode="decimal" required value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} /></Field>
        <Field label="Account" htmlFor="rc-acc"><Select id="rc-acc" value={v.account_id} onChange={(e) => setV({ ...v, account_id: e.target.value })}><option value="">Not set</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</Select></Field>
        <Field label="Next due" htmlFor="rc-next"><Input id="rc-next" type="date" required value={v.next_date} onChange={(e) => setV({ ...v, next_date: e.target.value })} /></Field>
        <Field label="Ends" htmlFor="rc-end" hint="Optional"><Input id="rc-end" type="date" value={v.end_date} onChange={(e) => setV({ ...v, end_date: e.target.value })} /></Field>
        {inflow
          ? <Field label="Customer" htmlFor="rc-cust"><Select id="rc-cust" value={v.customer_id} onChange={(e) => setV({ ...v, customer_id: e.target.value })}><option value="">None</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          : <Field label="Supplier" htmlFor="rc-sup"><Select id="rc-sup" value={v.supplier_id} onChange={(e) => setV({ ...v, supplier_id: e.target.value })}><option value="">None</option>{suppliers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>}
      </div>
    </FormDialog>
  );
}
