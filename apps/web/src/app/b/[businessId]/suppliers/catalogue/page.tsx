"use client";
import { BookOpen, Pencil, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { FilterBar, FilterSearch, FilterSelect } from "@/components/data/filter-bar";
import { CatalogueDialog } from "@/components/docs/catalogue-dialog";
import { SuppliersNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, type Schemas } from "@/lib/api/client";
import { date, money, pct, today } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useSuppliers } from "@/lib/hooks/lookups";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

export default function CataloguePage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const { values, set, query } = useFilters(["supplier_id", "q"] as const);
  const suppliers = useSuppliers().data?.data ?? [];
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/supplier-products", { params: { path, query } });
  const [editing, setEditing] = useState<Schemas["SupplierProduct"] | "new" | null>(null);
  const rows = q.data?.data ?? [];
  const t = today();
  return (
    <>
      <PageHeader title="Suppliers" description="Supplier price lists. Prices above what you last paid are flagged; expired prices are marked."
        actions={can("procurement.manage") && <Button onClick={() => setEditing("new")}><Plus /> Add item</Button>} />
      <SuppliersNav />
      <FilterBar>
        <FilterSelect label="Supplier" value={values.supplier_id} onChange={(supplier_id) => set({ supplier_id })} options={[{ value: "", label: "All suppliers" }, ...suppliers.map((s) => ({ value: s.id, label: s.name }))]} />
        <FilterSearch value={values.q} onChange={(v) => set({ q: v })} placeholder="Item name or code" />
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-60" /></div> : rows.length === 0 ? <Empty icon={BookOpen} title="No catalogue items" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Item</TH><TH>Supplier</TH><TH numeric>Price</TH><TH numeric>Last paid</TH><TH>Delivery</TH><TH>Valid until</TH>{can("procurement.manage") && <TH className="w-px"><span className="sr-only">Edit</span></TH>}</TR></THead>
            <TBody>
              {rows.map((c) => {
                const change = c.last_paid_unit_cents ? Math.round(((c.unit_price_cents - c.last_paid_unit_cents) * 10000) / c.last_paid_unit_cents) : null;
                const expired = c.valid_until !== null && c.valid_until < t;
                return (
                  <TR key={c.id} className={cn(!c.is_active && "opacity-60")}>
                    <TD>
                      {c.name}{!c.in_stock && <Badge tone="warning" className="ml-2">out of stock</Badge>}
                      <span className="block text-xs text-muted-foreground">{[c.supplier_sku, c.product_name && `for ${c.product_name}`].filter(Boolean).join(" · ")}</span>
                    </TD>
                    <TD><Link className="hover:underline" href={`/b/${businessID}/suppliers/${c.supplier_id}`}>{c.supplier_name}</Link></TD>
                    <TD numeric>{money(c.unit_price_cents)} <span className="text-muted-foreground">/ {c.unit}</span>{c.price_includes_vat && <span className="block text-xs text-muted-foreground">incl. VAT</span>}</TD>
                    <TD numeric>
                      {c.last_paid_unit_cents === null ? <span className="text-muted-foreground">-</span> : money(c.last_paid_unit_cents)}
                      {change !== null && change !== 0 && <span className={cn("block text-xs font-semibold", change > 0 ? "text-critical" : "text-good")}>{change > 0 ? "+" : ""}{pct(change)}</span>}
                    </TD>
                    <TD className="text-xs text-muted-foreground">{c.delivery_fee_cents ? money(c.delivery_fee_cents) : "Free"}{c.free_delivery_over_cents !== null && <><br />free over {money(c.free_delivery_over_cents, { whole: true })}</>}</TD>
                    <TD className={expired ? "font-semibold text-critical" : "text-muted-foreground"}>{c.valid_until ? `${date(c.valid_until)}${expired ? " (expired)" : ""}` : "-"}</TD>
                    {can("procurement.manage") && <TD><Button size="icon" variant="ghost" aria-label={`Edit ${c.name}`} onClick={() => setEditing(c)}><Pencil /></Button></TD>}
                  </TR>
                );
              })}
            </TBody>
          </Table>
        )}
      </Card>
      {editing && <CatalogueDialog item={editing === "new" ? null : editing} supplierId={editing === "new" ? values.supplier_id || undefined : undefined} onClose={() => setEditing(null)} />}
    </>
  );
}
