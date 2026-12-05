"use client";
import { zodResolver } from "@hookform/resolvers/zod";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { emptyLine, LineItems, toApiLines, type DocValues } from "@/components/forms/line-items";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { addDays, parseCents, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";

const line = z.object({
  description: z.string().trim().min(1, "Describe the line"),
  quantity: z.string().regex(/^\d+(\.\d{1,4})?$/, "Quantity, up to 4 decimals"),
  unit_price: z.string().refine((s) => parseCents(s) !== null, "Enter an amount like 1250.00"),
  account_id: z.string(),
  tax_rate_id: z.string(),
});

const schema = z.object({
  contact_id: z.string().min(1, "Choose who this is for"),
  date: z.string().min(1, "Required"),
  due_date: z.string(),
  reference: z.string(),
  notes: z.string(),
  prices_include_tax: z.boolean(),
  lines: z.array(line).min(1),
});

type Values = z.infer<typeof schema>;

export type DocumentSubmit = Omit<Values, "lines"> & { lines: ReturnType<typeof toApiLines> };

/** The shared invoice and bill form. post decides whether the document is posted to the ledger now. */
export function DocumentForm({ kind, contacts, onSubmit, contactId = "" }: {
  kind: "sales" | "purchases";
  contacts: { id: string; name: string; terms: number }[];
  contactId?: string;
  onSubmit: (v: DocumentSubmit, post: boolean) => Promise<void>;
}) {
  const [posting, setPosting] = useState<boolean | null>(null);
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { contact_id: contactId, date: today(), due_date: "", reference: "", notes: "", prices_include_tax: false, lines: [emptyLine()] },
  });
  const { errors } = form.formState;
  // A prefilled contact can only be selected once its option has loaded.
  const ready = contactId !== "" && contacts.some((c) => c.id === contactId);
  useEffect(() => {
    if (ready) form.setValue("contact_id", contactId);
  }, [ready, contactId, form]);
  const contact = contacts.find((c) => c.id === form.watch("contact_id"));
  const sales = kind === "sales";

  const submit = (post: boolean) => form.handleSubmit(async (v) => {
    setPosting(post);
    try {
      await onSubmit({ ...v, lines: toApiLines(v.lines) }, post);
    } catch (e) {
      applyApiError(e, form.setError);
    } finally {
      setPosting(null);
    }
  });

  const lineErrors: Record<string, { message?: string }> = {};
  errors.lines?.forEach?.((l, i) => {
    for (const [k, v] of Object.entries(l ?? {})) lineErrors[`lines.${i}.${k === "unit_price" ? "unit_price_cents" : k}`] = v as { message?: string };
  });

  return (
    <form onSubmit={(e) => e.preventDefault()} noValidate className="grid gap-6">
      <Card>
        <CardContent className="grid gap-5 pt-6 md:grid-cols-4">
          <Field label={sales ? "Customer" : "Supplier"} htmlFor="contact" error={errors.contact_id?.message} className="md:col-span-2">
            <Select id="contact" aria-invalid={!!errors.contact_id} {...form.register("contact_id")}>
              <option value="">Choose a {sales ? "customer" : "supplier"}</option>
              {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label={sales ? "Issue date" : "Bill date"} htmlFor="date" error={errors.date?.message}>
            <Input id="date" type="date" {...form.register("date")} />
          </Field>
          <Field label="Due date" htmlFor="due" hint={contact ? `Defaults to ${contact.terms} days: ${addDays(form.watch("date") || today(), contact.terms)}` : "Defaults to the contact's terms"}>
            <Input id="due" type="date" {...form.register("due_date")} />
          </Field>
          <Field label={sales ? "Reference" : "Supplier's invoice number"} htmlFor="reference" error={errors.reference?.message} className="md:col-span-2"
            hint={sales ? "Purchase order or job reference" : "Checked for duplicates per supplier"}>
            <Input id="reference" {...form.register("reference")} />
          </Field>
          <label className="flex items-center gap-2 self-end pb-2.5 md:col-span-2">
            <input type="checkbox" className="size-4 accent-m3-primary" {...form.register("prices_include_tax")} />
            <span className="text-sm font-medium">Prices include VAT</span>
          </label>
        </CardContent>
      </Card>
      <Card>
        <CardContent className="pt-6">
          <LineItems control={form.control as never} register={form.register as never} kind={kind} errors={lineErrors} />
        </CardContent>
      </Card>
      <Card>
        <CardContent className="pt-6">
          <Field label="Notes" htmlFor="notes" hint={sales ? "Shown on the invoice" : "For your team"}><Textarea id="notes" {...form.register("notes")} /></Field>
        </CardContent>
      </Card>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="secondary" loading={posting === false} disabled={posting !== null} onClick={submit(false)}>Save draft</Button>
        <Button type="button" loading={posting === true} disabled={posting !== null} onClick={submit(true)}>{sales ? "Save and issue" : "Save and post"}</Button>
      </div>
    </form>
  );
}

export type { DocValues };
