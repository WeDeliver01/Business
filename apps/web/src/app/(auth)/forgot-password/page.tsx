"use client";
import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { fetchClient } from "@/lib/api/client";
import { applyApiError } from "@/lib/forms";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div>
      <h1 className="text-headline-sm">Reset your password</h1>
      {sent ? (
        <p className="mt-4 text-sm text-muted-foreground">If an account exists for {email}, a reset link is on its way. It expires in one hour.</p>
      ) : (
        <form className="mt-8 grid gap-5"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await fetchClient.POST("/api/v1/auth/forgot-password", { body: { email } });
              setSent(true);
            } catch (err) {
              applyApiError(err);
            } finally {
              setBusy(false);
            }
          }}>
          <Field label="Email" htmlFor="email">
            <Input id="email" type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <Button type="submit" size="lg" loading={busy}>Send reset link</Button>
        </form>
      )}
      <Link href="/login" className="mt-6 inline-block text-sm font-semibold underline-offset-4 hover:underline">Back to sign in</Link>
    </div>
  );
}
