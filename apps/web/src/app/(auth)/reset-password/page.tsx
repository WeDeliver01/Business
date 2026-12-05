"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { fetchClient } from "@/lib/api/client";
import { applyApiError } from "@/lib/forms";

export default function ResetPasswordPage() {
  return <Suspense><Reset /></Suspense>;
}

function Reset() {
  const token = useSearchParams().get("token") ?? "";
  const [password, setPassword] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  if (done) {
    return (
      <div>
        <h1 className="text-headline-sm">Password changed</h1>
        <p className="mt-2 text-sm text-muted-foreground">Every other session has been signed out.</p>
        <Button asChild className="mt-6"><Link href="/login">Sign in</Link></Button>
      </div>
    );
  }
  return (
    <div>
      <h1 className="text-headline-sm">Choose a new password</h1>
      <form className="mt-8 grid gap-5"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await fetchClient.POST("/api/v1/auth/reset-password", { body: { token, password } });
            setDone(true);
          } catch (err) {
            applyApiError(err);
          } finally {
            setBusy(false);
          }
        }}>
        <Field label="New password" htmlFor="password" hint="At least 12 characters.">
          <Input id="password" type="password" minLength={12} required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
        <Button type="submit" size="lg" loading={busy} disabled={!token}>Change password</Button>
      </form>
    </div>
  );
}
