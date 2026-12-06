"use client";
import { Clock, Lock } from "lucide-react";
import Link from "next/link";
import { useMembership } from "@/components/billing/billing-view";
import { useBusiness, useBusinessId } from "@/lib/hooks/business";

/**
 * Tells everyone in a read-only business why nothing can be changed, and tells an owner whose
 * own access ends soon. Only owners are pointed at billing: the membership is theirs to pay.
 */
export function AccessBanner() {
  const { data: biz } = useBusiness();
  const id = useBusinessId();
  const owner = biz?.role === "owner";
  const m = useMembership();
  if (!biz) return null;
  const billing = `/b/${id}/settings/billing`;
  if (biz.access === "read_only") {
    return (
      <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-critical-wash bg-critical-wash/60 px-4 py-2.5 text-sm md:px-8 print:hidden">
        <Lock className="size-4 shrink-0 text-critical" aria-hidden />
        <p className="flex-1">
          <span className="font-semibold">This business is read-only.</span>{" "}
          {owner ? "Your membership has ended. Everything is still here to view and export; renew to record anything new." : "The owner's membership has ended. You can still view and export everything; ask the owner to renew."}
        </p>
        {owner && <Link href={billing} className="font-semibold underline underline-offset-4">Pay for membership</Link>}
      </div>
    );
  }
  const ms = m.data;
  if (owner && ms && (ms.status === "trialing" || ms.status === "active") && !ms.open_invoice && ms.days_left !== null && ms.days_left !== undefined && ms.days_left <= 5) {
    const what = ms.status === "trialing" ? "Your free trial" : "Your membership";
    return (
      <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-warning-wash bg-warning-wash/60 px-4 py-2.5 text-sm md:px-8 print:hidden">
        <Clock className="size-4 shrink-0 text-warning" aria-hidden />
        <p className="flex-1">{what} ends in {ms.days_left} {ms.days_left === 1 ? "day" : "days"}. After that your businesses become read-only until you pay.</p>
        <Link href={billing} className="font-semibold underline underline-offset-4">Pay for membership</Link>
      </div>
    );
  }
  return null;
}
