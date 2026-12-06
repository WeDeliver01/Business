"use client";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { SuspendedPanel } from "@/components/billing/suspended";
import { Sidebar } from "@/components/shell/sidebar";
import { Topbar } from "@/components/shell/topbar";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { useBusiness, useBusinessId } from "@/lib/hooks/business";

export default function BusinessLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  // The mobile menu is open for the page it was opened on, so any navigation closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === pathname;
  const setOpen = (o: boolean) => setOpenOn(o ? pathname : null);
  const business = useBusiness();
  const ref = useBusinessId();
  const router = useRouter();
  const slug = business.data?.slug;
  // The address always shows the business's slug: links made with its id, or with the slug in
  // other letter cases, are replaced with the canonical address.
  useEffect(() => {
    if (slug && ref !== slug) {
      router.replace(window.location.pathname.replace(`/b/${ref}`, `/b/${slug}`) + window.location.search);
    }
  }, [slug, ref, router]);

  return (
    <div className="min-h-screen lg:grid lg:grid-cols-[264px_1fr]">
      <aside className="sticky top-0 hidden h-screen lg:block print:hidden">
        <Sidebar />
      </aside>
      <DialogPrimitive.Root open={open} onOpenChange={setOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-m3-primary/40 lg:hidden" />
          <DialogPrimitive.Content className="fixed inset-y-0 left-0 z-50 w-72 lg:hidden" aria-describedby={undefined}>
            <DialogPrimitive.Title className="sr-only">Navigation</DialogPrimitive.Title>
            <Sidebar onNavigate={() => setOpen(false)} />
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
      <div className="min-w-0">
        <Topbar onMenu={() => setOpen(true)} />
        <main className="mx-auto max-w-[1400px] px-4 py-8 md:px-8 md:py-10">
          {business.isPending ? (
            <div className="grid gap-4"><Skeleton className="h-9 w-64" /><Skeleton className="h-40" /><Skeleton className="h-72" /></div>
          ) : business.error ? (
            <ErrorNote error={business.error} />
          ) : business.data.suspended_at ? (
            <SuspendedPanel name={business.data.trading_name || business.data.legal_name} since={business.data.suspended_at} reason={business.data.suspended_reason} />
          ) : (
            children
          )}
        </main>
      </div>
    </div>
  );
}
