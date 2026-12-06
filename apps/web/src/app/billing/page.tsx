"use client";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { BillingView } from "@/components/billing/billing-view";
import { Brand } from "@/components/shell/brand";

/** Billing outside any business, so it is reachable with no business or a read-only one. */
export default function BillingPage() {
  return (
    <div className="min-h-screen">
      <header className="flex h-16 items-center gap-4 border-b px-4 md:px-8">
        <Brand />
        <div className="flex-1" />
        <Link href="/businesses" className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" aria-hidden /> Your businesses</Link>
      </header>
      <main className="mx-auto max-w-[1100px] px-4 py-8 md:px-8 md:py-10">
        <h1 className="mb-8 text-headline-sm md:text-[28px]">Membership and billing</h1>
        <BillingView />
      </main>
    </div>
  );
}
