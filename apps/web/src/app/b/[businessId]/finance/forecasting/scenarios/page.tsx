"use client";
import { useQueryClient } from "@tanstack/react-query";
import { FlaskConical, LineChart, Pencil, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { ForecastingNav } from "@/components/docs/navs";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date, money, parseCents, today, count } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useCustomers } from "@/lib/hooks/lookups";
import { cn } from "@/lib/utils";

type Scenario = Schemas["Scenario"];
type Assumption = Schemas["AssumptionInput"] & { id: string };

const kindLabel: Record<string, string> = {
  revenue_change: "Sales change", cost_change: "Spending change", payment_delay: "Customers pay later", one_off: "One-off amount", recurring: "New recurring amount",
};

function describe(a: Assumption): string {
  switch (a.kind) {
    case "revenue_change":
    case "cost_change":
      return `${(a.change_bp ?? 0) > 0 ? "+" : ""}${((a.change_bp ?? 0) / 100).toFixed(1)}% ${a.kind === "revenue_change" ? "on receipts" : "on payments"}`;
    case "payment_delay":
      return `${count(a.delay_days ?? 0, "day")} later${a.customer_id ? " (one customer)" : " (all customers)"}`;
    default:
      return `${a.direction === "inflow" ? "+" : "-"}${money(a.amount_cents ?? 0)}${a.kind === "recurring" ? ` ${a.frequency}` : ""} from ${date(a.start_date)}`;
  }
}

export default function ScenariosPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/forecast/scenarios", { params: { path } });
  const ids = (q.data?.data ?? []).slice(0, 5).map((s) => s.id);
  const cmp = $api.useQuery("get", "/api/v1/businesses/{businessID}/forecast/compare", { params: { path, query: { scenario_ids: ids.join(",") } } }, { enabled: ids.length > 0 });
  const [editing, setEditing] = useState<Scenario | "new" | null>(null);
  const rows = q.data?.data ?? [];
  const summary = new Map((cmp.data?.data ?? []).map((s) => [s.scenario_id ?? "base", s]));
  const base = summary.get("base");

  async function remove(s: Scenario) {
    if (!confirm(`Delete the scenario "${s.name}"?`)) return;
    try {
      await fetchClient.DELETE("/api/v1/businesses/{businessID}/forecast/scenarios/{id}", { params: { path: { ...path, id: s.id } } });
      toast.success("Scenario deleted");
      qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    }
  }

  return (
    <>
      <PageHeader title="Forecasting" description="What if sales drop, a big client pays late, or you hire? Each scenario adjusts the base forecast with stated assumptions."
        actions={can("forecasts.manage") && <Button onClick={() => setEditing("new")}><Plus /> New scenario</Button>} />
      <ForecastingNav />
      <ErrorNote error={q.error ?? cmp.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty icon={FlaskConical} title="No scenarios yet" body="Create one to see how a change would move your cash." /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Scenario</TH><TH>Assumptions</TH><TH numeric>Lowest cash</TH><TH>Runs out</TH><TH className="w-px"><span className="sr-only">Actions</span></TH></TR></THead>
            <TBody>
              {base && (
                <TR className="bg-muted/40">
                  <TD className="font-medium">Base forecast</TD><TD className="text-muted-foreground">Committed items and run rate</TD>
                  <TD numeric>{money(base.lowest_cents)}<span className="block text-xs text-muted-foreground">{date(base.lowest_date)}</span></TD>
                  <TD className={base.first_negative_date ? "font-semibold text-critical" : "text-muted-foreground"}>{base.first_negative_date ? date(base.first_negative_date) : "No"}</TD><TD />
                </TR>
              )}
              {rows.map((s) => {
                const r = summary.get(s.id);
                return (
                  <TR key={s.id}>
                    <TD><span className="font-medium">{s.name}</span><span className="block text-xs text-muted-foreground">{s.horizon_days} days{s.description ? ` · ${s.description}` : ""}</span></TD>
                    <TD><ul className="grid gap-0.5 text-sm">{(s.assumptions ?? []).map((a) => <li key={a.id}><span className="font-medium">{a.label}:</span> <span className="text-muted-foreground">{describe(a)}</span></li>)}</ul></TD>
                    <TD numeric className={cn(r && base && r.lowest_cents < base.lowest_cents && "text-critical")}>{r ? <>{money(r.lowest_cents)}<span className="block text-xs text-muted-foreground">{date(r.lowest_date)}</span></> : "-"}</TD>
                    <TD className={r?.first_negative_date ? "font-semibold text-critical" : "text-muted-foreground"}>{r ? (r.first_negative_date ? date(r.first_negative_date) : "No") : "-"}</TD>
                    <TD className="whitespace-nowrap text-right">
                      <Button size="icon" variant="ghost" asChild aria-label={`Chart ${s.name}`}><Link href={`/b/${businessID}/finance/forecasting?scenario_id=${s.id}`}><LineChart /></Link></Button>
                      {can("forecasts.manage") && <>
                        <Button size="icon" variant="ghost" aria-label={`Edit ${s.name}`} onClick={() => setEditing(s)}><Pencil /></Button>
                        <Button size="icon" variant="ghost" aria-label={`Delete ${s.name}`} onClick={() => remove(s)}><Trash2 /></Button>
                      </>}
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        )}
      </Card>
      {rows.length > 5 && <p className="mt-2 text-xs text-muted-foreground">Comparison figures cover the first five scenarios.</p>}
      {editing && <ScenarioDialog scenario={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

const blank = (kind = "revenue_change"): Assumption => ({ id: crypto.randomUUID(), kind, label: "", change_bp: kind.endsWith("_change") ? -1000 : null, delay_days: kind === "payment_delay" ? 30 : null,
  amount_cents: null, direction: kind === "one_off" || kind === "recurring" ? "outflow" : null, frequency: kind === "recurring" ? "monthly" : null, start_date: kind === "one_off" || kind === "recurring" ? today() : null, customer_id: null });

function ScenarioDialog({ scenario, onClose }: { scenario: Scenario | null; onClose: () => void }) {
  const { path } = useBiz();
  const customers = useCustomers().data?.data ?? [];
  const [v, setV] = useState({ name: scenario?.name ?? "", description: scenario?.description ?? "", horizon_days: String(scenario?.horizon_days ?? 90) });
  const [list, setList] = useState<Assumption[]>(scenario?.assumptions?.map((a) => ({ ...a, id: a.id })) ?? [blank()]);
  const [amounts, setAmounts] = useState<Record<string, string>>(() => Object.fromEntries((scenario?.assumptions ?? []).map((a) => [a.id, a.amount_cents ? (a.amount_cents / 100).toFixed(2) : ""])));
  const upd = (i: number, patch: Partial<Assumption>) => setList((l) => l.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  const body = {
    name: v.name, description: orNull(v.description), horizon_days: Number(v.horizon_days) || 90,
    assumptions: list.map((a) => ({ ...a, amount_cents: a.kind === "one_off" || a.kind === "recurring" ? parseCents(amounts[a.id] ?? "") : null })),
  };
  return (
    <FormDialog wide title={scenario ? `Edit ${scenario.name}` : "New scenario"} success="Scenario saved" onClose={onClose}
      onSubmit={() => scenario
        ? fetchClient.PUT("/api/v1/businesses/{businessID}/forecast/scenarios/{id}", { params: { path: { ...path, id: scenario.id } }, body })
        : fetchClient.POST("/api/v1/businesses/{businessID}/forecast/scenarios", { params: { path }, body })}>
      <div className="grid gap-4 sm:grid-cols-[1fr_9rem]">
        <Field label="Name" htmlFor="sc-name"><Input id="sc-name" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="Lose the Waterfront contract" /></Field>
        <Field label="Horizon (days)" htmlFor="sc-h"><Input id="sc-h" inputMode="numeric" value={v.horizon_days} onChange={(e) => setV({ ...v, horizon_days: e.target.value })} /></Field>
      </div>
      <Field label="Description" htmlFor="sc-desc"><Textarea id="sc-desc" rows={2} value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></Field>
      <div className="grid gap-3">
        <p className="text-sm font-semibold">Assumptions</p>
        {list.map((a, i) => (
          <div key={a.id} className="grid gap-3 rounded-lg border p-3 sm:grid-cols-[11rem_1fr_auto]">
            <Select aria-label={`Assumption ${i + 1} type`} value={a.kind} onChange={(e) => { const n = blank(e.target.value); setList((l) => l.map((x, j) => (j === i ? { ...n, id: x.id, label: x.label } : x))); }}>
              {Object.entries(kindLabel).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </Select>
            <div className="grid gap-2 sm:grid-cols-2">
              <Input aria-label={`Assumption ${i + 1} label`} placeholder="Label" required value={a.label} onChange={(e) => upd(i, { label: e.target.value })} className="sm:col-span-2" />
              {(a.kind === "revenue_change" || a.kind === "cost_change") && (
                <label className="flex items-center gap-2 text-sm">Change (%)
                  <Input inputMode="decimal" className="w-28" value={((a.change_bp ?? 0) / 100).toString()} onChange={(e) => upd(i, { change_bp: Math.round(Number(e.target.value) * 100) || 0 })} />
                </label>
              )}
              {a.kind === "payment_delay" && <>
                <label className="flex items-center gap-2 text-sm">Days later<Input inputMode="numeric" className="w-24" value={String(a.delay_days ?? 0)} onChange={(e) => upd(i, { delay_days: Number(e.target.value) || 0 })} /></label>
                <Select aria-label="Customer" value={a.customer_id ?? ""} onChange={(e) => upd(i, { customer_id: e.target.value || null })}><option value="">All customers</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
              </>}
              {(a.kind === "one_off" || a.kind === "recurring") && <>
                <Select aria-label="Direction" value={a.direction ?? "outflow"} onChange={(e) => upd(i, { direction: e.target.value })}><option value="outflow">Money out</option><option value="inflow">Money in</option></Select>
                <Input aria-label="Amount" inputMode="decimal" placeholder="Amount" value={amounts[a.id] ?? ""} onChange={(e) => setAmounts((m) => ({ ...m, [a.id]: e.target.value }))} />
                <Input aria-label="Starts" type="date" value={a.start_date ?? ""} onChange={(e) => upd(i, { start_date: e.target.value || null })} />
                {a.kind === "recurring" && <Select aria-label="Frequency" value={a.frequency ?? "monthly"} onChange={(e) => upd(i, { frequency: e.target.value })}>{["weekly", "monthly", "quarterly", "annually"].map((f) => <option key={f} value={f}>{f}</option>)}</Select>}
              </>}
            </div>
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove assumption ${i + 1}`} onClick={() => setList((l) => l.filter((_, j) => j !== i))}><Trash2 /></Button>
          </div>
        ))}
        <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={() => setList((l) => [...l, blank()])}><Plus /> Add assumption</Button>
      </div>
    </FormDialog>
  );
}
