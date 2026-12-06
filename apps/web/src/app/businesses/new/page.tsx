"use client";
import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Field, Input, Select } from "@/components/ui/input";
import { ApiError, fetchClient } from "@/lib/api/client";
import { applyApiError } from "@/lib/forms";

const months = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

const schema = z
  .object({
    legal_name: z.string().trim().min(2, "Enter the registered name"),
    trading_name: z.string().trim(),
    registration_number: z.string().trim(),
    industry: z.string().trim(),
    financial_year_end_month: z.coerce.number().int().min(1).max(12),
    vat_registered: z.boolean(),
    vat_number: z.string().trim(),
  })
  .refine((v) => !v.vat_registered || /^4\d{9}$/.test(v.vat_number), {
    path: ["vat_number"],
    message: "A South African VAT number is 10 digits starting with 4",
  });

export default function NewBusinessPage() {
  const router = useRouter();
  const form = useForm({
    resolver: zodResolver(schema),
    defaultValues: { legal_name: "", trading_name: "", registration_number: "", industry: "", financial_year_end_month: 2, vat_registered: false, vat_number: "" },
  });
  const { errors } = form.formState;
  const [lapsed, setLapsed] = useState(false);
  const vat = form.watch("vat_registered");
  const submit = form.handleSubmit(async (v) => {
    const opt = (s: string) => (s ? s : null);
    try {
      const { data } = await fetchClient.POST("/api/v1/businesses", {
        body: { ...v, trading_name: opt(v.trading_name), registration_number: opt(v.registration_number), industry: opt(v.industry),
          vat_number: v.vat_registered ? v.vat_number : null },
      });
      router.replace(`/b/${data!.slug}`);
    } catch (e) {
      if (e instanceof ApiError && e.code === "membership_required") setLapsed(true);
      else applyApiError(e, form.setError);
    }
  });

  return (
    <main className="mx-auto max-w-2xl px-6 py-16">
      <p className="label-caps text-on-tertiary-fixed-variant">Set up</p>
      <h1 className="mt-2 text-headline-sm">Tell us about the business</h1>
      <p className="mt-1.5 text-sm text-muted-foreground">
        We create a South African chart of accounts, VAT rates and your first accounting periods. You can change all of it later.
      </p>
      {lapsed && (
        <div role="alert" className="mt-6 rounded-lg border border-critical-wash bg-critical-wash/50 px-4 py-3 text-sm">
          <p className="font-semibold text-critical">Your membership has ended</p>
          <p className="mt-0.5">Renew it to add a business. <Link href="/billing" className="font-semibold underline underline-offset-4">Membership and billing</Link></p>
        </div>
      )}
      <Card className="mt-8">
        <CardContent className="pt-6">
          <form onSubmit={submit} className="grid gap-5 sm:grid-cols-2" noValidate>
            <Field label="Registered name" htmlFor="legal_name" error={errors.legal_name?.message} className="sm:col-span-2">
              <Input id="legal_name" autoFocus placeholder="Acme Trading (Pty) Ltd" aria-invalid={!!errors.legal_name} {...form.register("legal_name")} />
            </Field>
            <Field label="Trading name" htmlFor="trading_name" hint="If different">
              <Input id="trading_name" {...form.register("trading_name")} />
            </Field>
            <Field label="Registration number" htmlFor="registration_number" hint="CIPC, e.g. 2019/123456/07">
              <Input id="registration_number" {...form.register("registration_number")} />
            </Field>
            <Field label="Industry" htmlFor="industry">
              <Input id="industry" placeholder="Hospitality, retail, construction..." {...form.register("industry")} />
            </Field>
            <Field label="Financial year ends" htmlFor="fye" hint="Most companies use February">
              <Select id="fye" {...form.register("financial_year_end_month")}>
                {months.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
              </Select>
            </Field>
            <label className="flex items-center gap-3 sm:col-span-2">
              <input type="checkbox" className="size-4 accent-m3-primary" {...form.register("vat_registered")} />
              <span className="text-sm font-medium">Registered for VAT</span>
            </label>
            {vat && (
              <Field label="VAT number" htmlFor="vat_number" error={errors.vat_number?.message}>
                <Input id="vat_number" inputMode="numeric" aria-invalid={!!errors.vat_number} {...form.register("vat_number")} />
              </Field>
            )}
            <div className="sm:col-span-2">
              <Button type="submit" size="lg" loading={form.formState.isSubmitting}>Create business</Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </main>
  );
}
