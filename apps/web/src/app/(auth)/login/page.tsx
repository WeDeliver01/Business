"use client";
import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { ApiError, fetchClient } from "@/lib/api/client";
import { applyApiError } from "@/lib/forms";

const credentials = z.object({ email: z.email("Enter a valid email"), password: z.string().min(1, "Enter your password") });
const mfa = z.object({ code: z.string().regex(/^\d{6}$/, "Enter the 6-digit code from your authenticator app") });

export default function LoginPage() {
  return <Suspense><Login /></Suspense>;
}

function safeNext(next: string | null) {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : "/businesses";
}

function Login() {
  const router = useRouter();
  const params = useSearchParams();
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const form = useForm({ resolver: zodResolver(credentials), defaultValues: { email: "", password: "" } });
  const code = useForm({ resolver: zodResolver(mfa), defaultValues: { code: "" } });

  const done = () => router.replace(safeNext(params.get("next")));

  const signIn = form.handleSubmit(async (body) => {
    setFailure(null);
    try {
      const { data } = await fetchClient.POST("/api/v1/auth/login", { body });
      if (data?.mfa_required && data.mfa_token) setMfaToken(data.mfa_token);
      else done();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setFailure("That email and password do not match an account.");
      else if (e instanceof ApiError && e.status === 429) setFailure("Too many attempts. Wait a minute and try again.");
      else applyApiError(e, form.setError);
    }
  });

  const verify = code.handleSubmit(async ({ code: c }) => {
    try {
      await fetchClient.POST("/api/v1/auth/mfa/verify", { body: { code: c, mfa_token: mfaToken! } });
      done();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) code.setError("code", { message: "That code is not valid. Codes change every 30 seconds." });
      else applyApiError(e, code.setError);
    }
  });

  if (mfaToken) {
    return (
      <div>
        <h1 className="text-headline-sm">Two-step verification</h1>
        <p className="mt-1.5 text-sm text-muted-foreground">Enter the code from your authenticator app.</p>
        <form onSubmit={verify} className="mt-8 grid gap-5" noValidate>
          <Field label="Authentication code" htmlFor="code" error={code.formState.errors.code?.message}>
            <Input id="code" inputMode="numeric" autoComplete="one-time-code" autoFocus maxLength={6} className="tabular text-lg tracking-[0.4em]"
              aria-invalid={!!code.formState.errors.code} {...code.register("code")} />
          </Field>
          <Button type="submit" size="lg" loading={code.formState.isSubmitting}>Verify</Button>
          <Button type="button" variant="link" onClick={() => setMfaToken(null)}>Use a different account</Button>
        </form>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-headline-sm">Sign in</h1>
      <p className="mt-1.5 text-sm text-muted-foreground">
        New here? <Link href={params.get("next") ? `/register?next=${encodeURIComponent(safeNext(params.get("next")))}` : "/register"} className="font-semibold text-foreground underline-offset-4 hover:underline">Create an account</Link>
      </p>
      <form onSubmit={signIn} className="mt-8 grid gap-5" noValidate>
        {failure && <p role="alert" className="rounded-md bg-critical-wash px-3 py-2 text-sm font-medium text-critical">{failure}</p>}
        <Field label="Email" htmlFor="email" error={form.formState.errors.email?.message}>
          <Input id="email" type="email" autoComplete="email" autoFocus aria-invalid={!!form.formState.errors.email} {...form.register("email")} />
        </Field>
        <Field label="Password" htmlFor="password" error={form.formState.errors.password?.message}>
          <Input id="password" type="password" autoComplete="current-password" aria-invalid={!!form.formState.errors.password} {...form.register("password")} />
        </Field>
        <div className="-mt-2 text-right">
          <Link href="/forgot-password" className="text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">Forgot password?</Link>
        </div>
        <Button type="submit" size="lg" loading={form.formState.isSubmitting}>Sign in</Button>
      </form>
    </div>
  );
}
