"use client";
import { AlertTriangle, Scale } from "lucide-react";
import { FilterBar, FilterSearch, FilterSelect } from "@/components/data/filter-bar";
import { ProcurementNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date, money, pct } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

export default function ComparePage() {
  const { path } = useBiz();
  const { values, set, query } = useFilters(["product_id", "q", "quantity"] as const);
  const products = $api.useQuery("get", "/api/v1/businesses/{businessID}/products", { params: { path } }).data?.data ?? [];
  const ready = !!(values.product_id || values.q);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/procurement/compare", { params: { path, query } }, { enabled: ready });
  const c = q.data;
  const offers = c?.offers ?? [];
  return (
    <>
      <PageHeader title="Procurement" description="Every supplier's offer for the same item, ranked on landed cost: price, VAT you cannot claim, delivery and minimum order." />
      <ProcurementNav />
      <FilterBar>
        <FilterSelect label="Product" value={values.product_id} onChange={(product_id) => set({ product_id, q: "" })} className="min-w-64"
          options={[{ value: "", label: "Choose a product" }, ...products.map((p) => ({ value: p.id, label: p.name }))]} />
        <FilterSearch value={values.q} onChange={(v) => set({ q: v, product_id: "" })} placeholder="Or search catalogue names" />
        <div className="grid gap-1">
          <label htmlFor="cmp-qty" className="text-xs font-medium text-muted-foreground">Quantity</label>
          <Input id="cmp-qty" inputMode="decimal" defaultValue={values.quantity || "1"} className="h-9 w-24" onBlur={(e) => set({ quantity: e.target.value })} onKeyDown={(e) => e.key === "Enter" && set({ quantity: (e.target as HTMLInputElement).value })} />
        </div>
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      {!ready ? <Card><Empty icon={Scale} title="Choose what to compare" body="Pick a product or search the supplier catalogue." /></Card>
        : q.isPending ? <Skeleton className="h-60" />
        : offers.length === 0 ? <Card><Empty title="No supplier offers this" body="Add catalogue items under Suppliers to compare them here." /></Card> : (
          <>
            <p className="mb-3 text-sm text-muted-foreground">{c?.basis}{c?.vat_recoverable ? " VAT is recoverable, so it does not count toward cost." : " VAT is not recoverable, so it counts toward cost."}</p>
            <Card>
              <Table>
                <THead><TR className="hover:bg-transparent"><TH numeric>Rank</TH><TH>Supplier</TH><TH numeric>Order qty</TH><TH numeric>Unit price</TH><TH numeric>Goods</TH><TH numeric>Delivery</TH><TH numeric>Landed cost</TH><TH numeric>Per unit</TH><TH>Terms</TH></TR></THead>
                <TBody>
                  {offers.map((o) => (
                    <TR key={o.id} className={cn(o.rank === 1 && "bg-good-wash/40")}>
                      <TD numeric className="font-semibold">{o.rank}</TD>
                      <TD>
                        <span className="font-medium">{o.supplier_name}</span> {o.rank === 1 && <Badge tone="good">lowest</Badge>}
                        <span className="block text-xs text-muted-foreground">{o.name}{o.supplier_sku ? ` · ${o.supplier_sku}` : ""} · updated {date(o.updated_at)}</span>
                        {(o.warnings ?? []).map((w) => <span key={w} className="mt-0.5 flex items-center gap-1 text-xs text-warning"><AlertTriangle className="size-3" aria-hidden />{w}</span>)}
                      </TD>
                      <TD numeric>{Number(o.order_qty)} {o.unit}</TD>
                      <TD numeric>
                        {money(o.unit_price_cents)}{o.price_includes_vat && <span className="block text-xs text-muted-foreground">incl. VAT</span>}
                        {o.price_change_vs_last_paid_bp !== null && o.price_change_vs_last_paid_bp !== 0 && (
                          <span className={cn("block text-xs font-semibold", o.price_change_vs_last_paid_bp > 0 ? "text-critical" : "text-good")}>{o.price_change_vs_last_paid_bp > 0 ? "+" : ""}{pct(o.price_change_vs_last_paid_bp)} vs last paid</span>
                        )}
                      </TD>
                      <TD numeric>{money(o.goods_ex_vat_cents)}</TD>
                      <TD numeric className="text-muted-foreground">{money(o.delivery_ex_vat_cents)}</TD>
                      <TD numeric className="font-semibold">{money(o.landed_cost_cents)}{o.saving_vs_highest_cents > 0 && <span className="block text-xs font-normal text-good">saves {money(o.saving_vs_highest_cents)}</span>}</TD>
                      <TD numeric>{money(o.landed_unit_cost_cents)}</TD>
                      <TD className="whitespace-nowrap text-xs text-muted-foreground">{o.lead_time_days ?? "-"} days lead<br />{o.payment_terms_days ?? "-"} days to pay</TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </Card>
          </>
        )}
    </>
  );
}
