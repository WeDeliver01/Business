"use client";
import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { fetchClient } from "@/lib/api/client";
import { $api } from "@/lib/api/client";
import { applyApiError } from "@/lib/forms";

const mustTick = (msg: string) => z.boolean().refine((v) => v, msg);

const schema = z.object({
  full_name: z.string().trim().min(2, "Enter your full name"),
  email: z.email("Enter a valid email"),
  password: z.string().min(12, "Use at least 12 characters"),
  accept_terms: mustTick("Accept the Terms and Conditions to continue"),
  acknowledge_privacy: mustTick("Confirm that you have read the Privacy Policy"),
  acknowledge_future_services: mustTick("Confirm that you have read the disclosure"),
  marketing_opt_in: z.boolean(),
});

export default function RegisterPage() {
  return <Suspense><Register /></Suspense>;
}

/** Only same-origin paths, so a crafted link cannot send a new user to another site. */
function safeNext(next: string | null) {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : null;
}

function Register() {
  const router = useRouter();
  const next = safeNext(useSearchParams().get("next"));
  // Nothing is pre-ticked: each acknowledgement is a separate, deliberate choice.
  const form = useForm({ resolver: zodResolver(schema), defaultValues: { full_name: "", email: "", password: "", accept_terms: false, acknowledge_privacy: false, acknowledge_future_services: false, marketing_opt_in: false } });
  const { errors } = form.formState;
  // The versions shown are sent back, so what is recorded is what the person saw.
  const legal = $api.useQuery("get", "/api/v1/legal", {});
  const shown = (legal.data?.documents ?? []).filter((d) => ["terms", "privacy_policy", "financial_intelligence_disclosure"].includes(d.document_type));
  const version = (t: string) => shown.find((d) => d.document_type === t)?.version;
  const submit = form.handleSubmit(async (body) => {
    try {
      await fetchClient.POST("/api/v1/auth/register", { body: { ...body, document_ids: shown.map((d) => d.id) } });
      // Someone arriving from an invitation joins that business instead of starting their own.
      router.replace(next ?? "/businesses/new");
    } catch (e) {
      applyApiError(e, form.setError);
    }
  });
  return (
    <div>
      <h1 className="text-headline-sm">Create your account</h1>
      <p className="mt-1.5 text-sm text-muted-foreground">
        Already have one? <Link href={next ? `/login?next=${encodeURIComponent(next)}` : "/login"} className="font-semibold text-foreground underline-offset-4 hover:underline">Sign in</Link>
      </p>
      <form onSubmit={submit} className="mt-8 grid gap-5" noValidate>
        <Field label="Full name" htmlFor="full_name" error={errors.full_name?.message}>
          <Input id="full_name" autoComplete="name" autoFocus aria-invalid={!!errors.full_name} {...form.register("full_name")} />
        </Field>
        <Field label="Work email" htmlFor="email" error={errors.email?.message}>
          <Input id="email" type="email" autoComplete="email" aria-invalid={!!errors.email} {...form.register("email")} />
        </Field>
        <Field label="Password" htmlFor="password" error={errors.password?.message} hint="At least 12 characters. A short phrase works well.">
          <Input id="password" type="password" autoComplete="new-password" aria-invalid={!!errors.password} {...form.register("password")} />
        </Field>
        <fieldset className="grid gap-3">
          <legend className="sr-only">Agreements</legend>
          <Check id="accept_terms" error={errors.accept_terms?.message} {...form.register("accept_terms")}>
            I accept the <DocLink type="terms">Terms and Conditions</DocLink>{version("terms") && <> (version {version("terms")})</>}.
          </Check>
          <Check id="acknowledge_privacy" error={errors.acknowledge_privacy?.message} {...form.register("acknowledge_privacy")}>
            I have read the <DocLink type="privacy_policy">Privacy Policy</DocLink>{version("privacy_policy") && <> (version {version("privacy_policy")})</>} and understand how my information is used.
          </Check>
          <Check id="acknowledge_future_services" error={errors.acknowledge_future_services?.message} {...form.register("acknowledge_future_services")}>
            I understand that Mind your Business intends to offer financial assessments and optional funding opportunities through participating financial institutions, and that my business information will not be shared with them without my specific authorisation (<DocLink type="financial_intelligence_disclosure">read the disclosure</DocLink>).
          </Check>
          <Check id="marketing_opt_in" {...form.register("marketing_opt_in")}>
            Email me about new financial intelligence features and funding opportunities. Optional; change it any time in Settings.
          </Check>
        </fieldset>
        <Button type="submit" size="lg" loading={form.formState.isSubmitting}>Create account</Button>
      </form>
    </div>
  );
}

function DocLink({ type, children }: { type: string; children: React.ReactNode }) {
  return <Link href={`/legal/${type}`} target="_blank" rel="noopener" className="font-semibold text-foreground underline underline-offset-2">{children}</Link>;
}

/** A checkbox with its sentence as the label, and its own error. */
function Check({ id, error, children, ...props }: React.InputHTMLAttributes<HTMLInputElement> & { error?: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="flex items-start gap-3 text-sm leading-snug text-m3-secondary">
        <input id={id} type="checkbox" aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined}
          className="mt-0.5 size-4 shrink-0 rounded border-input accent-[var(--color-primary)]" {...props} />
        <span>{children}</span>
      </label>
      {error && <p id={`${id}-error`} role="alert" className="mt-1 pl-7 text-xs text-destructive">{error}</p>}
    </div>
  );
}
