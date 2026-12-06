"use client";
import { Ban } from "lucide-react";
import { EftDetails, PaymentHistory } from "@/components/billing/eft";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/feedback";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";

/** Shown in place of every page while the platform has the business suspended. */
export function SuspendedPanel({ name, since, reason }: { name: string; since: string; reason: string | null }) {
  const { path } = useBiz();
  const { data: sub } = $api.useQuery("get", "/api/v1/businesses/{businessID}/subscription", { params: { path } });
  return (
    <Card className="mx-auto max-w-2xl">
      <CardContent className="grid gap-5 p-8">
        <div className="flex items-start gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-full bg-critical-wash"><Ban className="size-5 text-critical" aria-hidden /></span>
          <div>
            <h1 className="text-xl font-semibold tracking-tight">{name} is suspended</h1>
            <p className="mt-1 text-sm text-muted-foreground">Since {date(since)}{reason ? `: ${reason}` : ""}. Nothing has been deleted. Everyone gets access back as soon as the account is settled.</p>
          </div>
        </div>
        {!sub ? <Skeleton className="h-48" /> : <>
          <EftDetails sub={sub} />
          {(sub.payments ?? []).length > 0 && <div className="text-sm"><p className="mb-1 font-semibold">Payments received</p><PaymentHistory sub={sub} /></div>}
        </>}
      </CardContent>
    </Card>
  );
}
