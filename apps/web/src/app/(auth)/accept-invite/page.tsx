"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorNote } from "@/components/ui/feedback";
import { fetchClient } from "@/lib/api/client";

export default function AcceptInvitePage() {
  return <Suspense><Accept /></Suspense>;
}

function Accept() {
  const token = useSearchParams().get("token") ?? "";
  const router = useRouter();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // Signing in or registering returns here, so the invitation is accepted in one pass.
  const next = encodeURIComponent(`/accept-invite?token=${token}`);
  const accept = async () => {
    setBusy(true);
    setError(null);
    try {
      const { data } = await fetchClient.POST("/api/v1/invitations/accept", { body: { token } });
      router.replace(data ? `/b/${data.slug}` : "/businesses");
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <h1 className="text-headline-sm">Join a business</h1>
      <p className="mt-2 text-sm text-muted-foreground">
        Accept with the account the invitation was sent to. If you are not signed in, you will sign in first and come straight back.
      </p>
      <ErrorNote error={error} className="mt-6" />
      {!token && <p className="mt-6 text-sm text-critical">This link has no invitation in it. Open the link from the email again.</p>}
      <Button className="mt-6 w-full" size="lg" loading={busy} disabled={!token} onClick={accept}>Accept invitation</Button>
      <p className="mt-6 text-sm text-muted-foreground">
        New to Mind your Business?{" "}
        <Link href={`/register?next=${next}`} className="font-semibold text-foreground underline-offset-4 hover:underline">Create your account</Link>{" "}
        with the invited email, then accept.
      </p>
    </div>
  );
}
