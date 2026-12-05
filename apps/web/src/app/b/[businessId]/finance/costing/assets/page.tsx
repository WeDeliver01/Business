"use client";
import { Calculator, Plus, Warehouse } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { OperationsNav } from "@/components/docs/navs";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient } from "@/lib/api/client";
import { addMonths, date, money, parseCents, startOfMonth, today, count } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useAccounts, useCostCentres } from "@/lib/hooks/lookups";

export default function AssetsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/assets", { params: { path } });
  const [adding, setAdding] = useState(false);
  const [running, setRunning] = useState(false);
  const rows = q.data?.data ?? [];
  const tot = rows.reduce((t, a) => ({ cost: t.cost + a.cost_cents, acc: t.acc + a.accumulated_depreciation_cents, carrying: t.carrying + a.carrying_value_cents, monthly: t.monthly + (a.status === "active" ? a.monthly_depreciation_cents : 0) }), { cost: 0, acc: 0, carrying: 0, monthly: 0 });
  return (
    <>
      <PageHeader title="Operations" description="The fixed asset register. Depreciation is straight-line and posts one journal per month."
        actions={
          <>
            {can("journals.post") && rows.length > 0 && <Button variant="secondary" onClick={() => setRunning(true)}><Calculator /> Run depreciation</Button>}
            {can("operations.manage") && <Button onClick={() => setAdding(true)}><Plus /> Register asset</Button>}
          </>
        } />
      <OperationsNav />
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty icon={Warehouse} title="No assets registered" body="Buy the asset through a bill coded to a fixed-asset account, then register it here so it depreciates." /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Asset</TH><TH>Acquired</TH><TH numeric>Life</TH><TH numeric>Cost</TH><TH numeric>Depreciated</TH><TH numeric>Carrying value</TH><TH numeric>Per month</TH><TH>Status</TH></TR></THead>
            <TBody>
              {rows.map((a) => (
                <TR key={a.id}>
                  <TD><span className="font-medium">{a.name}</span><span className="block text-xs text-muted-foreground">{a.category}</span></TD>
                  <TD className="whitespace-nowrap">{date(a.acquisition_date)}</TD>
                  <TD numeric className="text-muted-foreground">{a.useful_life_months} mo</TD>
                  <TD numeric><Link className="hover:underline" href={`/b/${businessID}/finance/transactions?account_id=${a.asset_account_id}`}>{money(a.cost_cents)}</Link></TD>
                  <TD numeric><Link className="hover:underline" href={`/b/${businessID}/finance/transactions?account_id=${a.accumulated_depreciation_account_id}`}>{money(a.accumulated_depreciation_cents)}</Link></TD>
                  <TD numeric className="font-semibold">{money(a.carrying_value_cents)}</TD>
                  <TD numeric className="text-muted-foreground">{money(a.monthly_depreciation_cents)}</TD>
                  <TD><StatusBadge status={a.status} /></TD>
                </TR>
              ))}
              <TR className="font-semibold hover:bg-transparent">
                <TD colSpan={3}>Total</TD><TD numeric>{money(tot.cost)}</TD><TD numeric>{money(tot.acc)}</TD><TD numeric>{money(tot.carrying)}</TD><TD numeric>{money(tot.monthly)}</TD><TD />
              </TR>
            </TBody>
          </Table>
        )}
      </Card>
      {adding && <AssetDialog onClose={() => setAdding(false)} />}
      {running && <DepreciationDialog onClose={() => setRunning(false)} />}
    </>
  );
}

function AssetDialog({ onClose }: { onClose: () => void }) {
  const { path } = useBiz();
  const accounts = (useAccounts().data?.data ?? []).filter((a) => a.is_active);
  const centres = useCostCentres().data?.data ?? [];
  const fixed = accounts.filter((a) => a.subtype === "fixed_asset");
  const accum = accounts.filter((a) => a.subtype === "accumulated_depreciation");
  const expense = accounts.filter((a) => a.subtype === "depreciation");
  const [v, setV] = useState({ name: "", category: "", acquisition_date: today(), cost: "", residual: "0", life: "60", asset_account_id: "", accumulated_depreciation_account_id: "", depreciation_expense_account_id: "", cost_centre_id: "" });
  const cost = parseCents(v.cost) ?? 0;
  const residual = parseCents(v.residual) ?? 0;
  const life = Number(v.life) || 0;
  const monthly = life > 0 && cost > residual ? Math.round((cost - residual) / life) : 0;
  return (
    <FormDialog title="Register an asset" success="Asset registered" onClose={onClose} wide disabled={!cost || !life}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/assets", {
        params: { path },
        body: {
          name: v.name, category: v.category, acquisition_date: v.acquisition_date, cost_cents: cost, residual_cents: residual, useful_life_months: life,
          asset_account_id: v.asset_account_id || fixed[0]?.id || "", accumulated_depreciation_account_id: v.accumulated_depreciation_account_id || accum[0]?.id || "",
          depreciation_expense_account_id: orNull(v.depreciation_expense_account_id), cost_centre_id: orNull(v.cost_centre_id),
        },
      })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" htmlFor="as-name"><Input id="as-name" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} placeholder="Combi oven" /></Field>
        <Field label="Category" htmlFor="as-cat"><Input id="as-cat" required value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })} placeholder="Kitchen equipment" /></Field>
        <Field label="Acquired" htmlFor="as-date"><Input id="as-date" type="date" required value={v.acquisition_date} onChange={(e) => setV({ ...v, acquisition_date: e.target.value })} /></Field>
        <Field label="Useful life (months)" htmlFor="as-life"><Input id="as-life" inputMode="numeric" required value={v.life} onChange={(e) => setV({ ...v, life: e.target.value })} /></Field>
        <Field label="Cost" htmlFor="as-cost" hint="Excluding VAT you can claim"><Input id="as-cost" inputMode="decimal" required value={v.cost} onChange={(e) => setV({ ...v, cost: e.target.value })} /></Field>
        <Field label="Residual value" htmlFor="as-res"><Input id="as-res" inputMode="decimal" value={v.residual} onChange={(e) => setV({ ...v, residual: e.target.value })} /></Field>
        <Field label="Asset account" htmlFor="as-acc"><Select id="as-acc" value={v.asset_account_id} onChange={(e) => setV({ ...v, asset_account_id: e.target.value })}>{fixed.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</Select></Field>
        <Field label="Accumulated depreciation account" htmlFor="as-accum"><Select id="as-accum" value={v.accumulated_depreciation_account_id} onChange={(e) => setV({ ...v, accumulated_depreciation_account_id: e.target.value })}>{accum.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</Select></Field>
        <Field label="Depreciation expense account" htmlFor="as-exp"><Select id="as-exp" value={v.depreciation_expense_account_id} onChange={(e) => setV({ ...v, depreciation_expense_account_id: e.target.value })}><option value="">Default</option>{expense.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</Select></Field>
        <Field label="Cost centre" htmlFor="as-cc"><Select id="as-cc" value={v.cost_centre_id} onChange={(e) => setV({ ...v, cost_centre_id: e.target.value })}><option value="">None</option>{centres.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      </div>
      {monthly > 0 && <p className="rounded-lg bg-muted/70 px-4 py-3 text-sm">Depreciates <span className="tabular font-semibold">{money(monthly)}</span> a month for {count(life, "month")}.</p>}
    </FormDialog>
  );
}

function DepreciationDialog({ onClose }: { onClose: () => void }) {
  const { path } = useBiz();
  const [m, setM] = useState(addMonths(startOfMonth(today()), -1).slice(0, 7));
  return (
    <FormDialog title="Run depreciation" description="Charges one month for every active asset. Running a month twice charges nothing more." submitLabel="Post depreciation" success="Depreciation posted" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/assets/depreciation", { params: { path }, body: { month: m } })}>
      <Field label="Month" htmlFor="dep-month"><Input id="dep-month" type="month" required value={m} onChange={(e) => setM(e.target.value)} /></Field>
    </FormDialog>
  );
}
