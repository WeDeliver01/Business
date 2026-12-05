"use client";
import { useState } from "react";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { Field, Input, Textarea } from "@/components/ui/input";
import { fetchClient, type Schemas } from "@/lib/api/client";
import { useBiz } from "@/lib/hooks/business";

/** Creates or edits a supplier, including the purchasing fields (category, lead time) the customer form does not have. */
export function SupplierDialog({ supplier, onClose }: { supplier?: Schemas["Supplier"] | null; onClose: () => void }) {
  const { path } = useBiz();
  const [v, setV] = useState({
    name: supplier?.name ?? "", category: supplier?.category ?? "", email: supplier?.email ?? "", phone: supplier?.phone ?? "", vat_number: supplier?.vat_number ?? "",
    payment_terms_days: String(supplier?.payment_terms_days ?? 30), lead_time_days: supplier?.lead_time_days?.toString() ?? "", address: supplier?.address ?? "", notes: supplier?.notes ?? "",
  });
  const vatOk = v.vat_number === "" || /^4\d{9}$/.test(v.vat_number);
  const body = {
    name: v.name, category: orNull(v.category), email: orNull(v.email), phone: orNull(v.phone), vat_number: orNull(v.vat_number),
    payment_terms_days: Number(v.payment_terms_days) || 0, lead_time_days: v.lead_time_days ? Number(v.lead_time_days) : null, address: orNull(v.address), notes: orNull(v.notes),
  };
  const f = (k: keyof typeof v) => ({ value: v[k], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV({ ...v, [k]: e.target.value }) });
  return (
    <FormDialog wide title={supplier ? `Edit ${supplier.name}` : "New supplier"} success={supplier ? "Supplier saved" : "Supplier added"} onClose={onClose} disabled={!vatOk}
      onSubmit={() => supplier
        ? fetchClient.PATCH("/api/v1/businesses/{businessID}/suppliers/{id}", { params: { path: { ...path, id: supplier.id } }, body })
        : fetchClient.POST("/api/v1/businesses/{businessID}/suppliers", { params: { path }, body })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" htmlFor="s-name"><Input id="s-name" required {...f("name")} /></Field>
        <Field label="Category" htmlFor="s-cat" hint="For example: seafood, packaging, utilities"><Input id="s-cat" {...f("category")} /></Field>
        <Field label="Email" htmlFor="s-email"><Input id="s-email" type="email" {...f("email")} /></Field>
        <Field label="Phone" htmlFor="s-phone"><Input id="s-phone" type="tel" {...f("phone")} /></Field>
        <Field label="VAT number" htmlFor="s-vat" error={vatOk ? undefined : "10 digits starting with 4"}><Input id="s-vat" inputMode="numeric" {...f("vat_number")} /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Pays in (days)" htmlFor="s-terms"><Input id="s-terms" inputMode="numeric" {...f("payment_terms_days")} /></Field>
          <Field label="Lead time (days)" htmlFor="s-lead"><Input id="s-lead" inputMode="numeric" {...f("lead_time_days")} /></Field>
        </div>
      </div>
      <Field label="Address" htmlFor="s-addr"><Textarea id="s-addr" rows={2} {...f("address")} /></Field>
      <Field label="Notes" htmlFor="s-notes"><Textarea id="s-notes" rows={2} {...f("notes")} /></Field>
    </FormDialog>
  );
}
