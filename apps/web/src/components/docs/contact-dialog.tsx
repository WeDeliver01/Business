"use client";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/input";
import { fetchClient } from "@/lib/api/client";
import { applyApiError } from "@/lib/forms";
import { useBiz } from "@/lib/hooks/business";

const schema = z.object({
  name: z.string().trim().min(1, "Enter a name"),
  email: z.union([z.literal(""), z.email("Enter a valid email")]),
  phone: z.string(),
  vat_number: z.union([z.literal(""), z.string().regex(/^4\d{9}$/, "10 digits starting with 4")]),
  payment_terms_days: z.coerce.number().int().min(0).max(365),
  address: z.string(),
  notes: z.string(),
});

/** Creates a customer or a supplier. */
export function ContactDialog({ open, onOpenChange, kind }: { open: boolean; onOpenChange: (o: boolean) => void; kind: "customer" | "supplier" }) {
  const { path } = useBiz();
  const qc = useQueryClient();
  const form = useForm({ resolver: zodResolver(schema), defaultValues: { name: "", email: "", phone: "", vat_number: "", payment_terms_days: 30, address: "", notes: "" } });
  const { errors } = form.formState;
  const submit = form.handleSubmit(async (v) => {
    const opt = (s: string) => s || null;
    try {
      if (kind === "customer") {
        await fetchClient.POST("/api/v1/businesses/{businessID}/customers", { params: { path }, body: {
          name: v.name, email: opt(v.email), phone: opt(v.phone), vat_number: opt(v.vat_number), payment_terms_days: v.payment_terms_days,
          billing_address: opt(v.address), notes: opt(v.notes) } });
      } else {
        await fetchClient.POST("/api/v1/businesses/{businessID}/suppliers", { params: { path }, body: {
          name: v.name, email: opt(v.email), phone: opt(v.phone), vat_number: opt(v.vat_number), payment_terms_days: v.payment_terms_days,
          address: opt(v.address), notes: opt(v.notes) } });
      }
      toast.success(`${v.name} added`);
      qc.invalidateQueries();
      form.reset();
      onOpenChange(false);
    } catch (e) {
      applyApiError(e, form.setError);
    }
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={kind === "customer" ? "New customer" : "New supplier"}>
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2" noValidate>
          <Field label="Name" htmlFor="c-name" error={errors.name?.message} className="sm:col-span-2"><Input id="c-name" autoFocus {...form.register("name")} /></Field>
          <Field label="Email" htmlFor="c-email" error={errors.email?.message}><Input id="c-email" type="email" {...form.register("email")} /></Field>
          <Field label="Phone" htmlFor="c-phone"><Input id="c-phone" type="tel" {...form.register("phone")} /></Field>
          <Field label="VAT number" htmlFor="c-vat" error={errors.vat_number?.message}><Input id="c-vat" inputMode="numeric" {...form.register("vat_number")} /></Field>
          <Field label="Payment terms (days)" htmlFor="c-terms" error={errors.payment_terms_days?.message}><Input id="c-terms" type="number" min={0} {...form.register("payment_terms_days")} /></Field>
          <Field label="Address" htmlFor="c-address" className="sm:col-span-2"><Textarea id="c-address" {...form.register("address")} /></Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={form.formState.isSubmitting}>Save</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
