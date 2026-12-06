"use client";
import { ArrowRight, CreditCard, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api } from "@/lib/api/client";

export default function BusinessesPage() {
  const router = useRouter();
  const { data, isPending, error } = $api.useQuery("get", "/api/v1/businesses");
  const list = data?.data ?? [];
  useEffect(() => {
    if (!data) return;
    if (list.length === 0) router.replace("/businesses/new");
    else if (list.length === 1) router.replace(`/b/${list[0]!.slug}`);
  }, [data, list, router]);

  return (
    <main className="mx-auto max-w-xl px-6 py-20">
      <p className="label-caps text-on-tertiary-fixed-variant">Mind your Business</p>
      <h1 className="mt-2 text-headline-sm">Choose a business</h1>
      <div className="mt-8 grid gap-3">
        {isPending && [0, 1].map((i) => <Skeleton key={i} className="h-16" />)}
        <ErrorNote error={error} />
        {list.map((b) => (
          <Link key={b.id} href={`/b/${b.slug}`}
            className="group flex items-center justify-between rounded-xl border bg-card px-5 py-4 shadow-ambient transition-shadow hover:shadow-ambient-hover">
            <div>
              <p className="font-semibold">{b.trading_name || b.legal_name}</p>
              <p className="text-sm capitalize text-muted-foreground">{b.role.replace(/_/g, " ")}</p>
            </div>
            <ArrowRight className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
          </Link>
        ))}
        <div className="mt-2 flex flex-wrap gap-2">
          <Button asChild variant="secondary">
            <Link href="/businesses/new"><Plus /> Add a business</Link>
          </Button>
          <Button asChild variant="ghost">
            <Link href="/billing"><CreditCard /> Membership and billing</Link>
          </Button>
        </div>
      </div>
    </main>
  );
}
