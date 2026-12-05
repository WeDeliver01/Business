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
import { applyApiError } from "@/lib/forms";

const schema = z.object({
  full_name: z.string().trim().min(2, "Enter your full name"),
  email: z.email("Enter a valid email"),
  password: z.string().min(12, "Use at least 12 characters"),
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
  const form = useForm({ resolver: zodResolver(schema), defaultValues: { full_name: "", email: "", password: "" } });
  const { errors } = form.formState;
  const submit = form.handleSubmit(async (body) => {
    try {
      await fetchClient.POST("/api/v1/auth/register", { body });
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
        <Button type="submit" size="lg" loading={form.formState.isSubmitting}>Create account</Button>
        <p className="text-xs leading-relaxed text-muted-foreground">
          We process your personal information under POPIA only to run your account. Your business records are visible only to people you invite.
        </p>
      </form>
    </div>
  );
}
