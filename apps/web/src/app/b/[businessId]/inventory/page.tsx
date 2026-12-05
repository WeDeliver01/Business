"use client";
import { ClipboardCheck, PackagePlus, Search, ShoppingCart } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { CountTile } from "@/components/biz/detail";
import { MovementDialog, qty } from "@/components/biz/inventory";
import { FormDialog, keepOpen } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

const keys = ["filter", "q", "category"] as const;

export default function InventoryPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const f = useFilters(keys);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/stock", { params: { path, query: f.query } });
  const everything = $api.useQuery("get", "/api/v1/businesses/{businessID}/stock", { params: { path } });
  const [dialog, setDialog] = useState<"" | "move" | "count">("");
  const rows = q.data?.data ?? [];
  const all = (everything.data?.data ?? []).filter((r) => r.track_stock);
  const b = `/b/${businessID}`;
  const manage = can("inventory.manage");
  const negative = all.filter((r) => Number(r.on_hand) < 0).length;
  return (
    <>
      <PageHeader eyebrow="Operations" title="Inventory" description="What is on hand, what is on order and what needs reordering. Goods received on purchase orders add stock automatically."
        actions={manage && (
          <>
            <Button variant="secondary" onClick={() => setDialog("count")}><ClipboardCheck /> Stocktake</Button>
            <Button onClick={() => setDialog("move")}><PackagePlus /> Record movement</Button>
          </>
        )} />
      {q.data?.disclaimer && <p className="-mt-4 mb-6 max-w-3xl text-xs text-muted-foreground">{q.data.disclaimer}</p>}
      <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <CountTile label="Products counted" value={all.length} href={`${b}/inventory`} />
        <CountTile label="At or below reorder point" value={all.filter((r) => r.below_reorder).length} href={`${b}/inventory?filter=reorder`} tone={all.some((r) => r.below_reorder) ? "attention" : "neutral"} />
        <CountTile label="Negative on hand" value={negative} href={`${b}/inventory?filter=negative`} tone={negative > 0 ? "critical" : "neutral"} hint={negative > 0 ? "More issued than recorded in" : undefined} />
        <CountTile label="On order" value={all.filter((r) => Number(r.on_order) > 0).length} href={`${b}/procurement/orders?status=approved`} />
      </div>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="relative">
          <span className="sr-only">Search products</span>
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input className="h-9 w-56 pl-9" placeholder="Name or SKU" defaultValue={f.values.q} onKeyDown={(e) => e.key === "Enter" && f.set({ q: e.currentTarget.value })} onBlur={(e) => f.set({ q: e.target.value })} />
        </label>
        <Select aria-label="Show" className="h-9 w-52" value={f.values.filter} onChange={(e) => f.set({ filter: e.target.value })}>
          <option value="">Counted products</option><option value="reorder">Needs reordering</option><option value="negative">Negative on hand</option><option value="untracked">Not counted</option>
        </Select>
      </div>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? (
          <Empty title="No products here" body="Turn on stock counting for a product from its settings, or add products under Suppliers." action={<Button asChild variant="secondary"><Link href={`${b}/suppliers/products`}>Products</Link></Button>} />
        ) : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Product</TH><TH>Category</TH><TH numeric>On hand</TH><TH numeric>On order</TH><TH numeric>Reorder at</TH><TH>Supplier</TH><TH>Last movement</TH></TR></THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.product_id}>
                  <TD><Link className="font-medium hover:underline" href={`${b}/inventory/${r.product_id}`}>{r.name}</Link>{r.sku && <div className="text-xs text-muted-foreground">{r.sku}</div>}</TD>
                  <TD className="text-muted-foreground">{r.category ?? "-"}</TD>
                  <TD numeric className={cn(Number(r.on_hand) < 0 && "font-semibold text-critical")}>{r.track_stock ? `${qty(r.on_hand)} ${r.unit}` : "-"}{r.below_reorder && <Badge tone="warning" className="ml-2">reorder</Badge>}</TD>
                  <TD numeric>{Number(r.on_order) > 0 ? qty(r.on_order) : "-"}</TD>
                  <TD numeric className="text-muted-foreground">{qty(r.reorder_point)}</TD>
                  <TD>{r.preferred_supplier_id ? <Link className="hover:underline" href={`${b}/suppliers/${r.preferred_supplier_id}`}>{r.preferred_supplier_name}</Link> : <span className="text-muted-foreground">-</span>}</TD>
                  <TD className="tabular text-muted-foreground">{r.last_movement_at ? date(r.last_movement_at) : "Never"}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {f.values.filter === "reorder" && rows.length > 0 && can("procurement.request") && (
        <p className="mt-4 text-sm"><Link className="inline-flex items-center gap-1 font-semibold hover:underline" href={`${b}/procurement/requests`}><ShoppingCart className="size-4" /> Raise a purchase request for these</Link></p>
      )}
      {dialog === "move" && <MovementDialog items={all} onClose={() => setDialog("")} />}
      {dialog === "count" && <StocktakeDialog items={all} onClose={() => setDialog("")} />}
    </>
  );
}

function StocktakeDialog({ items, onClose }: { items: Schemas["Level"][]; onClose: () => void }) {
  const { path } = useBiz();
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [reason, setReason] = useState("Stocktake");
  const [result, setResult] = useState<Schemas["StocktakeResult"] | null>(null);
  const lines = Object.entries(counts).filter(([, c]) => c.trim() !== "").map(([product_id, counted]) => ({ product_id, counted }));
  if (result) {
    return (
      <FormDialog title="Stocktake recorded" submitLabel="Close" success="Stocktake complete" onClose={onClose} onSubmit={async () => undefined}>
        <p className="text-sm">{result.adjusted} adjusted, {result.unchanged} matched.</p>
        {(result.variances ?? []).length > 0 && (
          <ul className="grid gap-1 text-sm">{(result.variances ?? []).map((x) => <li key={x.product_id} className="flex justify-between"><span>{x.name}</span><span className="tabular">expected {qty(x.expected)}, counted {qty(x.counted)} ({Number(x.variance) > 0 ? "+" : ""}{qty(x.variance)})</span></li>)}</ul>
        )}
        <p className="text-xs text-muted-foreground">{result.disclaimer}</p>
      </FormDialog>
    );
  }
  return (
    <FormDialog wide title="Stocktake" description="Enter what you counted. Only products with a count are adjusted, each as one movement with the reason below." submitLabel="Record counts" success="Counts recorded" onClose={onClose} disabled={lines.length === 0}
      onSubmit={async () => {
        const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/stocktakes", { params: { path }, body: { reason, lines } });
        if (data) setResult(data);
        return keepOpen;
      }}>
      <Input aria-label="Reason" value={reason} onChange={(e) => setReason(e.target.value)} />
      <div className="max-h-96 overflow-y-auto rounded-lg border">
        <Table>
          <THead><TR className="hover:bg-transparent"><TH>Product</TH><TH numeric>System says</TH><TH numeric>Counted</TH></TR></THead>
          <TBody>
            {items.map((i) => (
              <TR key={i.product_id}>
                <TD>{i.name}</TD>
                <TD numeric className="text-muted-foreground">{qty(i.on_hand)} {i.unit}</TD>
                <TD numeric><Input aria-label={`Counted ${i.name}`} className="ml-auto h-8 w-28 text-right" inputMode="decimal" value={counts[i.product_id] ?? ""} onChange={(e) => setCounts({ ...counts, [i.product_id]: e.target.value })} /></TD>
              </TR>
            ))}
          </TBody>
        </Table>
      </div>
    </FormDialog>
  );
}
