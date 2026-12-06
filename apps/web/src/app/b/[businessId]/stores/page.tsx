"use client";
import { AlertTriangle, Plus, ShoppingBag } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ConnectStoreDialog, type Platform, platformLabel, platforms, syncedAgo as ago } from "@/components/stores/dialogs";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api, type Schemas } from "@/lib/api/client";
import { count, money } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";


export default function StoresPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const router = useRouter();
  const sp = useSearchParams();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/stores", { params: { path } });
  const stores = q.data?.data ?? [];
  const manage = can("stores.manage");
  const open = sp.get("connect") as Platform | null;
  const setOpen = (p: Platform | "" | null) => router.replace(p !== null ? `?connect=${p}` : "?", { scroll: false });
  const b = `/b/${businessID}`;
  const live = stores.filter((s) => s.status !== "disconnected");
  const month = live.reduce((t, s) => t + s.sales_month_cents, 0);

  return (
    <>
      <PageHeader eyebrow="Customers" title="Online stores"
        description="Sales, orders and products from your WooCommerce, Shopify or custom-built store, read into the business. Paid orders can be recorded as income automatically."
        actions={manage && stores.length > 0 && <Button onClick={() => setOpen("")}><Plus /> Connect a store</Button>} />
      <ErrorNote error={q.error} className="mb-6" />
      {q.isPending ? <div className="grid gap-4 md:grid-cols-2"><Skeleton className="h-48" /><Skeleton className="h-48" /></div> : stores.length === 0 ? (
        <Card>
          <CardHeader><div><CardTitle>Connect your online store</CardTitle><CardDescription>Orders are read every 15 minutes. Nothing is changed in your store: access is read-only.</CardDescription></div></CardHeader>
          <CardContent>
            <ul className="grid gap-4 md:grid-cols-3">
              {platforms.map((p) => (
                <li key={p.key} className="flex flex-col rounded-lg border p-4">
                  <ShoppingBag className="size-5 text-muted-foreground" aria-hidden />
                  <p className="mt-2 font-semibold">{p.title}</p>
                  <p className="mt-1 flex-1 text-sm text-muted-foreground">{p.body}</p>
                  {manage && <Button className="mt-4 self-start" size="sm" variant={p.key === "woocommerce" ? "primary" : "secondary"} onClick={() => setOpen(p.key)}>Connect {p.key === "custom" ? "custom store" : p.title}</Button>}
                </li>
              ))}
            </ul>
            {!manage && <p className="mt-4 text-sm text-muted-foreground">Ask an administrator or manager to connect a store.</p>}
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-6">
          {live.length > 1 && <p className="text-sm text-muted-foreground">{count(live.length, "store")} connected · {money(month, { whole: true })} in sales this month</p>}
          <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {stores.map((s) => <StoreCard key={s.id} s={s} href={`${b}/stores/${s.id}`} />)}
          </ul>
        </div>
      )}
      {open !== null && (
        <ConnectStoreDialog initial={open || undefined} onClose={() => setOpen(null)}
          onConnected={(s) => router.push(`${b}/stores/${s.id}${s.platform === "custom" ? "" : "?first=1"}`)} />
      )}
    </>
  );
}

function StoreCard({ s, href }: { s: Schemas["Store"]; href: string }) {
  return (
    <li>
      <Link href={href} className="block h-full rounded-xl border bg-card p-5 shadow-ambient transition-shadow hover:shadow-ambient-hover">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate font-semibold">{s.name}</p>
            <p className="truncate text-xs text-muted-foreground">{platformLabel[s.platform]}{s.url ? ` · ${s.url.replace(/^https:\/\//, "")}` : ""}</p>
          </div>
          {s.status !== "active" && <StatusBadge status={s.status} />}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-3">
          <div><p className="text-xs text-muted-foreground">Sales this month</p><p className="mt-0.5 text-xl font-semibold tabular">{money(s.sales_month_cents, { whole: true })}</p></div>
          <div><p className="text-xs text-muted-foreground">Orders this month</p><p className="mt-0.5 text-xl font-semibold tabular">{s.orders_month}</p></div>
        </div>
        <p className="mt-4 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>{s.platform === "custom" ? "Last order received" : "Read"} {ago(s.last_synced_at)}</span>
          {s.awaiting_payment > 0 && <span>{count(s.awaiting_payment, "order")} awaiting payment</span>}
          <span>{s.post_to_books ? "Recorded in the books" : "Not recorded in the books"}</span>
        </p>
        {s.last_error && s.status === "active" && (
          <p className="mt-3 flex gap-2 rounded-md bg-critical-wash/60 px-3 py-2 text-xs text-critical"><AlertTriangle className="size-3.5 shrink-0" aria-hidden />{s.last_error}</p>
        )}
      </Link>
    </li>
  );
}
