"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { orNull } from "@/components/forms/form-dialog";
import { type DocValues, emptyLine, LineItems, toApiLines } from "@/components/forms/line-items";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { fetchClient } from "@/lib/api/client";
import { money, parseCents, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useBusiness } from "@/lib/hooks/business";
import { useCostCentres, useProjects, useSuppliers } from "@/lib/hooks/lookups";

type Values = DocValues & { supplier_id: string; order_date: string; expected_date: string; delivery: string; cost_centre_id: string; project_id: string; notes: string };

export default function NewOrderPage() {
  const { businessID, path } = useBiz();
  const router = useRouter();
  const threshold = useBusiness().data?.settings.po_approval_threshold_cents;
  const suppliers = (useSuppliers().data?.data ?? []).filter((s) => s.is_active);
  const centres = useCostCentres().data?.data ?? [];
  const projects = useProjects().data?.data ?? [];
  const [busy, setBusy] = useState<boolean | null>(null);
  const f = useForm<Values>({ defaultValues: { supplier_id: "", order_date: today(), expected_date: "", delivery: "", cost_centre_id: "", project_id: "", notes: "", prices_include_tax: false, lines: [emptyLine()] } });
  const lineErrors: Record<string, { message?: string }> = {};
  for (const [k, v] of Object.entries(f.formState.errors)) if (k.startsWith("lines.")) lineErrors[k] = v as { message?: string };

  const save = (submit: boolean) => f.handleSubmit(async (v) => {
    setBusy(submit);
    try {
      const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/purchase-orders", {
        params: { path },
        body: {
          supplier_id: v.supplier_id, order_date: v.order_date, expected_date: orNull(v.expected_date), delivery_fee_cents: parseCents(v.delivery) ?? 0,
          cost_centre_id: orNull(v.cost_centre_id), project_id: orNull(v.project_id), notes: orNull(v.notes), submit, lines: toApiLines(v.lines),
        },
      });
      if (data) router.push(`/b/${businessID}/procurement/orders/${data.id}`);
    } catch (err) {
      applyApiError(err, f.setError as never);
    } finally {
      setBusy(null);
    }
  });

  return (
    <>
      <PageHeader title="New purchase order" description={threshold !== undefined ? `Prices exclude VAT. Orders over ${money(threshold, { whole: true })} including VAT need approval before they are sent.` : "Prices exclude VAT."} />
      <form onSubmit={(e) => e.preventDefault()} className="grid gap-6">
        <Card>
          <CardContent className="grid gap-5 pt-6 md:grid-cols-4">
            <Field label="Supplier" htmlFor="po-sup" className="md:col-span-2">
              <Select id="po-sup" {...f.register("supplier_id", { required: true })}><option value="">Choose a supplier</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select>
            </Field>
            <Field label="Order date" htmlFor="po-date"><Input id="po-date" type="date" {...f.register("order_date")} /></Field>
            <Field label="Expected delivery" htmlFor="po-exp"><Input id="po-exp" type="date" {...f.register("expected_date")} /></Field>
            <Field label="Delivery fee" htmlFor="po-del"><Input id="po-del" inputMode="decimal" {...f.register("delivery")} /></Field>
            <Field label="Cost centre" htmlFor="po-cc"><Select id="po-cc" {...f.register("cost_centre_id")}><option value="">None</option>{centres.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
            <Field label="Project" htmlFor="po-proj" className="md:col-span-2"><Select id="po-proj" {...f.register("project_id")}><option value="">None</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          </CardContent>
        </Card>
        <Card><CardContent className="pt-6"><LineItems control={f.control as never} register={f.register as never} kind="purchases" errors={lineErrors} /></CardContent></Card>
        <Card><CardContent className="pt-6"><Field label="Notes for the supplier" htmlFor="po-notes"><Textarea id="po-notes" {...f.register("notes")} /></Field></CardContent></Card>
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" loading={busy === false} disabled={busy !== null} onClick={save(false)}>Save draft</Button>
          <Button type="button" loading={busy === true} disabled={busy !== null} onClick={save(true)}>Save and submit</Button>
        </div>
      </form>
    </>
  );
}
