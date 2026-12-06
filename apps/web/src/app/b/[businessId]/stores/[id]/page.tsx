"use client";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, KeyRound, RefreshCw, Settings2, Unplug } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { BackLink, CountTile, DetailList } from "@/components/biz/detail";
import { FilterBar, FilterDate, FilterSearch, FilterSelect } from "@/components/data/filter-bar";
import { PageHeader } from "@/components/shell/page-header";
import { PushExample, PushKeyDialog, platformLabel, StoreSettingsDialog, syncedAgo } from "@/components/stores/dialogs";
import { DailySales } from "@/components/stores/sales-chart";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { applyApiError } from "@/lib/forms";
import { count, date, money } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";

const keys = ["tab", "state", "q", "from", "to", "first"] as const;
const states = [
  { value: "", label: "All orders" }, { value: "paid", label: "Paid" }, { value: "pending", label: "Awaiting payment" },
  { value: "partially_refunded", label: "Partly refunded" }, { value: "refunded", label: "Refunded" }, { value: "cancelled", label: "Cancelled" },
  { value: "not_posted", label: "Not recorded in the books" },
];
const triggerLabel: Record<string, string> = { connect: "On connect", manual: "Read now", schedule: "Every 15 minutes", push: "Sent by the store" };
const qty = (s: string) => s.replace(/\.?0+$/, "");

export default function StorePage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const router = useRouter();
  const p = { ...path, id };
  const { values, set } = useFilters(keys);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/stores/{id}", { params: { path: p } });
  const s = q.data;
  const manage = can("stores.manage");
  const [dialog, setDialog] = useState<"" | "settings">("");
  const [newKey, setNewKey] = useState<Schemas["Connected"] | null>(null);
  const [syncing, setSyncing] = useState(false);
  const b = `/b/${businessID}`;

  const sync = async (first = false) => {
    setSyncing(true);
    try {
      const { data: run } = await fetchClient.POST("/api/v1/businesses/{businessID}/stores/{id}/sync", { params: { path: p } });
      if (run?.status === "ok") {
        toast.success(run.orders_received === 0 && !first ? "No new or changed orders" :
          `${count(run.orders_received, "order")} read${run.orders_new ? `, ${run.orders_new} new` : ""}${run.entries_posted ? `, ${count(run.entries_posted, "entry", "entries")} recorded` : ""}`);
      } else if (run) toast.error(run.error ?? "The store could not be read");
    } catch (err) {
      applyApiError(err);
    } finally {
      setSyncing(false);
      qc.invalidateQueries();
    }
  };

  // Right after connecting, read the store's orders while the owner watches.
  const started = useRef(false);
  useEffect(() => {
    if (values.first && s && !started.current) {
      started.current = true;
      set({ first: "" });
      void sync(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values.first, s]);

  const rotate = async () => {
    if (!confirm("Replace the push key? The old key stops working at once, so your store must be updated with the new one.")) return;
    try {
      const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/stores/{id}/key", { params: { path: p } });
      if (data) setNewKey(data);
    } catch (err) {
      applyApiError(err);
    }
  };
  const disconnect = async () => {
    if (!s || !confirm(`Disconnect ${s.name}? Its key is deleted and no more orders are read. Orders already here and anything recorded in the books stay.`)) return;
    try {
      await fetchClient.DELETE("/api/v1/businesses/{businessID}/stores/{id}", { params: { path: p } });
      toast.success("Store disconnected");
      qc.invalidateQueries();
      router.push(`${b}/stores`);
    } catch (err) {
      applyApiError(err);
    }
  };

  const tab = values.tab || "orders";
  const off = s?.status === "disconnected";
  return (
    <>
      <BackLink href={`${b}/stores`}>Online stores</BackLink>
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-64" /> : s && (
        <>
          <PageHeader eyebrow={platformLabel[s.platform]} title={s.name}
            description={<>
              {s.url && <><a href={s.url} target="_blank" rel="noreferrer" className="hover:underline">{s.url.replace(/^https:\/\//, "")}</a> · </>}
              {syncing ? "Reading orders now" : `${s.platform === "custom" ? "Last order received" : "Last read"} ${syncedAgo(s.last_synced_at)}`}
              {s.status !== "active" && <span className="ml-2"><StatusBadge status={s.status} /></span>}
            </>}
            actions={manage && !off && <>
              {s.platform !== "custom" && s.status === "active" && <Button variant="secondary" loading={syncing} onClick={() => sync()}><RefreshCw /> Read orders now</Button>}
              <Button variant="secondary" onClick={() => setDialog("settings")}><Settings2 /> Settings</Button>
            </>} />

          {s.last_error && !off && (
            <div role="alert" className="mb-6 flex gap-3 rounded-lg border border-critical-wash bg-critical-wash/50 px-4 py-3 text-sm">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-critical" aria-hidden />
              <div><p className="font-semibold text-critical">The last read failed</p><p className="text-on-error-container">{s.last_error}</p></div>
            </div>
          )}

          <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <CountTile label="Sales this month" value={money(s.sales_month_cents, { whole: true })} hint={`${count(s.orders_month, "order")} since ${date(s.month_from)}`} />
            <CountTile label="Sales this financial year" value={money(s.sales_year_cents, { whole: true })} hint={`since ${date(s.year_from)}`} />
            <CountTile label="Awaiting payment" value={s.awaiting_payment} tone={s.awaiting_payment > 0 ? "attention" : "neutral"}
              href={s.awaiting_payment > 0 ? `?tab=orders&state=pending` : undefined} hint="Orders placed, not yet paid" />
            <CountTile label="In the books" value={s.post_to_books ? "Recorded" : "Not recorded"}
              hint={s.post_to_books ? `into ${s.deposit_account_name ?? "the bank"} as ${s.income_account_name ?? "store sales"}` : "Sales show here only"} />
          </div>

          <div className="mb-6 grid gap-6 xl:grid-cols-3">
            <Card className="xl:col-span-2">
              <CardHeader><div><CardTitle>Sales by day</CardTitle><CardDescription>Paid orders over the last 30 days, including VAT and shipping, less refunds</CardDescription></div></CardHeader>
              <CardContent><DailySales days={s.daily ?? []} /></CardContent>
            </Card>
            <Card>
              <CardHeader><div><CardTitle>Best sellers</CardTitle><CardDescription>This month, by sales</CardDescription></div></CardHeader>
              <CardContent><TopProducts items={s.top_products ?? []} /></CardContent>
            </Card>
          </div>

          <Tabs value={tab} onValueChange={(t) => set({ tab: t === "orders" ? "" : t })}>
            <TabsList>
              <TabsTrigger value="orders">Orders ({s.orders_total})</TabsTrigger>
              <TabsTrigger value="products">Products ({s.products})</TabsTrigger>
              <TabsTrigger value="history">{s.platform === "custom" ? "Deliveries" : "Read history"}</TabsTrigger>
              <TabsTrigger value="connection">Connection</TabsTrigger>
            </TabsList>
            <TabsContent value="orders" className="mt-4"><Orders storeId={id} values={values} set={set} /></TabsContent>
            <TabsContent value="products" className="mt-4"><Products storeId={id} tracked={s.track_stock} /></TabsContent>
            <TabsContent value="history" className="mt-4"><Runs storeId={id} /></TabsContent>
            <TabsContent value="connection" className="mt-4">
              <Card>
                <CardContent className="grid gap-6 pt-6">
                  <DetailList cols={3} items={([
                    ["Platform", platformLabel[s.platform]],
                    s.url ? ["Address", s.url] : null,
                    [s.platform === "custom" ? "Push key" : "Credential", s.credential_hint ? <code key="h" className="text-xs">{s.credential_hint}</code> : null],
                    ["Orders read from", date(s.sync_from)],
                    ["Connected", date(s.created_at)],
                    ["Status", <StatusBadge key="st" status={s.status} />],
                    ["Paid orders", s.post_to_books ? `Recorded as income into ${s.deposit_account_name ?? "the bank"}` : "Not recorded in the books"],
                    ["Income source", s.post_to_books ? s.income_account_name : null],
                    ["Buyers", s.link_customers ? "Added to Customers by email" : "Not added to Customers"],
                    ["Stock", s.track_stock ? "Sold items taken out of Inventory by SKU" : "Not changed"],
                  ] as ([string, React.ReactNode] | null)[]).filter((x): x is [string, React.ReactNode] => x !== null)} />
                  {s.platform === "custom" && !off && (
                    <div className="grid gap-4 border-t pt-6">
                      <div className="flex flex-wrap items-center justify-between gap-3">
                        <div><p className="font-semibold">Sending orders from your store</p><p className="text-sm text-muted-foreground">Your developer posts orders to this address with the push key.</p></div>
                        {manage && <Button variant="secondary" size="sm" onClick={rotate}><KeyRound /> Replace key</Button>}
                      </div>
                      <PushExample url={s.ingest_url ?? ""} keyText={`<push key ${s.credential_hint ?? ""}>`} />
                    </div>
                  )}
                  {manage && !off && (
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-6">
                      <p className="text-sm text-muted-foreground">Disconnecting deletes the key and stops reading orders. Orders here and entries in the books stay.</p>
                      <Button variant="secondary" onClick={disconnect}><Unplug /> Disconnect store</Button>
                    </div>
                  )}
                </CardContent>
              </Card>
            </TabsContent>
          </Tabs>
          {dialog === "settings" && <StoreSettingsDialog store={s} onClose={() => setDialog("")} />}
          {newKey && <PushKeyDialog store={newKey} onClose={() => setNewKey(null)} />}
        </>
      )}
    </>
  );
}

function TopProducts({ items }: { items: Schemas["TopProduct"][] }) {
  if (items.length === 0) return <p className="py-6 text-sm text-muted-foreground">No paid orders this month yet.</p>;
  const max = Math.max(1, ...items.map((i) => i.sales_cents));
  return (
    <ul className="grid gap-3">
      {items.map((i) => (
        <li key={`${i.sku}-${i.name}`} title={`${i.name}: ${qty(i.quantity)} sold, ${money(i.sales_cents)}`}>
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
            <span className="truncate">{i.name}<span className="ml-1.5 text-xs text-muted-foreground">× {qty(i.quantity)}</span></span>
            <span className="shrink-0 font-semibold tabular">{money(i.sales_cents, { whole: true })}</span>
          </div>
          <div className="h-2 rounded-full bg-muted"><div className="h-2 rounded-full bg-series-1" style={{ width: `${Math.max(2, (i.sales_cents / max) * 100)}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}

function Orders({ storeId, values, set }: { storeId: string; values: Record<(typeof keys)[number], string>; set: (p: Partial<Record<(typeof keys)[number], string>>) => void }) {
  const { businessID, path } = useBiz();
  const query = Object.fromEntries((["state", "q", "from", "to"] as const).filter((k) => values[k]).map((k) => [k, values[k]]));
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/stores/{id}/orders", { params: { path: { ...path, id: storeId }, query: { ...query, limit: 200 } } });
  const rows = q.data?.data ?? [];
  const filtered = Object.keys(query).length > 0;
  return (
    <>
      <FilterBar active={filtered} onClear={() => set({ state: "", q: "", from: "", to: "" })}>
        <FilterSelect label="Orders" value={values.state} onChange={(state) => set({ state })} options={states} />
        <FilterSearch value={values.q} onChange={(v) => set({ q: v })} placeholder="Order number or buyer" />
        <FilterDate label="From" value={values.from} onChange={(from) => set({ from })} />
        <FilterDate label="To" value={values.to} onChange={(to) => set({ to })} />
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <Skeleton className="m-4 h-40" /> : rows.length === 0 ? (
          <Empty title={filtered ? "No orders match" : "No orders yet"} body={filtered ? "Try other filters." : "Orders show here once the store has been read or sends its first order."} />
        ) : (
          <Table>
            <THead><TR><TH>Order</TH><TH>Placed</TH><TH>Buyer</TH><TH numeric>Items</TH><TH>Status</TH><TH>Books</TH><TH numeric>Total</TH></TR></THead>
            <TBody>
              {rows.map((o) => (
                <TR key={o.id}>
                  <TD><Link href={`/b/${businessID}/stores/orders/${o.id}`} className="font-medium hover:underline">#{o.number}</Link></TD>
                  <TD className="text-muted-foreground">{date(o.order_date)}</TD>
                  <TD>
                    {o.customer_id ? <Link href={`/b/${businessID}/crm/customers/${o.customer_id}`} className="hover:underline">{o.customer_name ?? o.customer_email}</Link> : (o.customer_name ?? o.customer_email ?? <span className="text-muted-foreground">Guest</span>)}
                  </TD>
                  <TD numeric>{qty(o.item_count)}</TD>
                  <TD><StatusBadge status={o.state} /></TD>
                  <TD>{o.sale_entry_id ? <Badge tone="good">Recorded</Badge> : o.post_note ? <span title={o.post_note}><Badge tone="warning">Not recorded</Badge></span> : <span className="text-xs text-muted-foreground">-</span>}</TD>
                  <TD numeric className="font-semibold">
                    {o.currency !== "ZAR" ? `${o.currency} ${(o.total_cents / 100).toFixed(2)}` : money(o.total_cents)}
                    {o.refunded_cents > 0 && <span className="block text-xs font-normal text-muted-foreground">{money(o.refunded_cents)} refunded</span>}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {rows.length === 200 && <p className="mt-3 text-sm text-muted-foreground">Showing the latest 200. Narrow the dates to see older orders.</p>}
    </>
  );
}

function Products({ storeId, tracked }: { storeId: string; tracked: boolean }) {
  const { businessID, path } = useBiz();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/stores/{id}/products", { params: { path: { ...path, id: storeId } } });
  const rows = q.data?.data ?? [];
  return (
    <>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <Skeleton className="m-4 h-40" /> : rows.length === 0 ? (
          <Empty title="No products yet" body="Products show here once the store has been read or sends them." />
        ) : (
          <>
            <CardHeader><CardDescription>
              Products as the store lists them. {tracked ? "Where the SKU matches a product in Inventory, sales take stock out of it." : "Turn on stock tracking in Settings to take sold items out of Inventory."}
            </CardDescription></CardHeader>
            <Table>
              <THead><TR><TH>Product</TH><TH>SKU</TH><TH numeric>Price</TH><TH numeric>Store stock</TH><TH>In Inventory</TH><TH numeric>Sold this month</TH></TR></THead>
              <TBody>
                {rows.map((x) => (
                  <TR key={x.id}>
                    <TD className="font-medium">{x.name}{x.status && x.status !== "active" && x.status !== "publish" && <Badge className="ml-2">{x.status}</Badge>}</TD>
                    <TD className="text-muted-foreground">{x.sku ?? "-"}</TD>
                    <TD numeric>{x.price_cents !== null ? money(x.price_cents) : "-"}</TD>
                    <TD numeric>{x.stock_quantity !== null ? qty(x.stock_quantity) : "-"}</TD>
                    <TD>{x.product_id ? <Link href={`/b/${businessID}/inventory/${x.product_id}`} className="hover:underline">{x.product_name}{x.on_hand !== null && <span className="text-muted-foreground"> · {qty(x.on_hand)} on hand</span>}</Link> : <span className="text-muted-foreground">Not matched</span>}</TD>
                    <TD numeric>{qty(x.sold_month) || "0"}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </>
        )}
      </Card>
    </>
  );
}

function Runs({ storeId }: { storeId: string }) {
  const { path } = useBiz();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/stores/{id}/runs", { params: { path: { ...path, id: storeId } } });
  const rows = q.data?.data ?? [];
  const when = new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <Skeleton className="m-4 h-40" /> : rows.length === 0 ? <Empty title="Nothing yet" body="Each read of the store, or delivery from it, is listed here." /> : (
          <Table>
            <THead><TR><TH>When</TH><TH>How</TH><TH>Result</TH><TH numeric>Orders</TH><TH numeric>New</TH><TH numeric>Changed</TH><TH numeric>Products</TH><TH numeric>Entries recorded</TH></TR></THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id}>
                  <TD className="whitespace-nowrap">{when.format(new Date(r.started_at))}</TD>
                  <TD className="text-muted-foreground">{triggerLabel[r.trigger] ?? r.trigger}</TD>
                  <TD>{r.status === "ok" ? <StatusBadge status="ok" /> : <span title={r.error ?? ""}><StatusBadge status="failed" /><span className="ml-2 text-xs text-muted-foreground">{r.error}</span></span>}</TD>
                  <TD numeric>{r.orders_received}</TD>
                  <TD numeric>{r.orders_new}</TD>
                  <TD numeric>{r.orders_changed}</TD>
                  <TD numeric>{r.products_received}</TD>
                  <TD numeric>{r.entries_posted}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
