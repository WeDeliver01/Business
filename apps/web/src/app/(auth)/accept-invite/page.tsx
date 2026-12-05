"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorNote } from "@/components/ui/feedback";
import { ApiError, fetchClient } from "@/lib/api/client";

export default function AcceptInvitePage() {
  return <Suspense><Accept /></Suspense>;
}

function Accept() {
  const token = useSearchParams().get("token") ?? "";
  const router = useRouter();
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const next = encodeURIComponent(`/accept-invite?token=${token}`);
  return (
    <div>
      <h1 className="text-headline-sm">Join a business</h1>
      <p className="mt-2 text-sm text-muted-foreground">Accept the invitation with the account the invitation was sent to.</p>
      {error instanceof ApiError && error.status === 401 ? (
        <div className="mt-6 grid gap-3">
          <Button asChild><Link href={`/login?next=${next}`}>Sign in to accept</Link></Button>
          <Button asChild variant="secondary"><Link href={`/register`}>Create an account first</Link></Button>
        </div>
      ) : (
        <>
          <ErrorNote error={error} className="mt-6" />
          <Button className="mt-6 w-full" size="lg" loading={busy} disabled={!token}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const { data } = await fetchClient.POST("/api/v1/invitations/accept", { body: { token } });
                router.replace(data ? `/b/${data.id}` : "/businesses");
              } catch (e) {
                setError(e);
              } finally {
                setBusy(false);
              }
            }}>
            Accept invitation
          </Button>
        </>
      )}
    </div>
  );
}
