"use client";
import { Package, Pencil, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { FilterBar, FilterSearch, FilterSelect } from "@/components/data/filter-bar";
import { SuppliersNav } from "@/components/docs/navs";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { money, parseCents, pct } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useAccounts, useTaxRates } from "@/lib/hooks/lookups";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

type Product = Schemas["Product"];

export default function ProductsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const { values, set, query } = useFilters(["q", "kind"] as const);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/products", { params: { path, query } });
  const [editing, setEditing] = useState<Product | "new" | null>(null);
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader title="Suppliers" description="What you buy and sell. Linking supplier catalogue items to these lets the app compare offers like for like."
        actions={can("operations.manage") && <Button onClick={() => setEditing("new")}><Plus /> New product</Button>} />
      <SuppliersNav />
      <FilterBar>
        <FilterSelect label="Kind" value={values.kind} onChange={(kind) => set({ kind })} options={[{ value: "", label: "Products and services" }, { value: "product", label: "Products" }, { value: "service", label: "Services" }]} />
        <FilterSearch value={values.q} onChange={(v) => set({ q: v })} placeholder="Name or SKU" />
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-60" /></div> : rows.length === 0 ? <Empty icon={Package} title="No products" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Product</TH><TH>Unit</TH><TH numeric>Cost</TH><TH numeric>Sale price</TH><TH numeric>Margin</TH><TH className="w-px"><span className="sr-only">Actions</span></TH></TR></THead>
            <TBody>
              {rows.map((p) => (
                <TR key={p.id} className={cn(!p.is_active && "opacity-60")}>
                  <TD>{p.name} {p.kind === "service" && <Badge>service</Badge>}{!p.is_active && <Badge className="ml-1">archived</Badge>}{p.sku && <span className="block text-xs text-muted-foreground tabular">{p.sku}</span>}</TD>
                  <TD className="text-muted-foreground">{p.unit}</TD>
                  <TD numeric>{p.cost_price_cents === null ? "-" : money(p.cost_price_cents)}</TD>
                  <TD numeric>{p.sale_price_cents === null ? "-" : money(p.sale_price_cents)}</TD>
                  <TD numeric className={cn(p.margin_bp !== null && p.margin_bp < 0 && "text-critical")}>{p.margin_bp === null ? "-" : pct(p.margin_bp)}</TD>
                  <TD className="whitespace-nowrap text-right">
                    {p.kind === "product" && <Button size="sm" variant="ghost" asChild><Link href={`/b/${businessID}/procurement/compare?product_id=${p.id}`}>Compare</Link></Button>}
                    {can("operations.manage") && <Button size="icon" variant="ghost" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}><Pencil /></Button>}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {editing && <ProductDialog product={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function ProductDialog({ product, onClose }: { product: Product | null; onClose: () => void }) {
  const { path } = useBiz();
  const accounts = (useAccounts().data?.data ?? []).filter((a) => a.is_active);
  const rates = (useTaxRates().data?.data ?? []).filter((r) => r.is_active);
  const amt = (c: number | null | undefined) => (c === null || c === undefined ? "" : (c / 100).toFixed(2));
  const [v, setV] = useState({
    name: product?.name ?? "", sku: product?.sku ?? "", kind: product?.kind ?? "product", unit: product?.unit ?? "each", cost: amt(product?.cost_price_cents), sale: amt(product?.sale_price_cents),
    tax_rate_id: product?.tax_rate_id ?? "", income_account_id: product?.income_account_id ?? "", expense_account_id: product?.expense_account_id ?? "", is_active: product?.is_active ?? true,
  });
  const body = {
    name: v.name, sku: orNull(v.sku), kind: v.kind, unit: v.unit, cost_price_cents: v.cost.trim() ? parseCents(v.cost) : null, sale_price_cents: v.sale.trim() ? parseCents(v.sale) : null,
    tax_rate_id: orNull(v.tax_rate_id), income_account_id: orNull(v.income_account_id), expense_account_id: orNull(v.expense_account_id), is_active: v.is_active,
  };
  const t = (k: keyof typeof v) => ({ value: v[k] as string, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value }) });
  return (
    <FormDialog wide title={product ? `Edit ${product.name}` : "New product"} success="Product saved" onClose={onClose}
      onSubmit={() => product
        ? fetchClient.PATCH("/api/v1/businesses/{businessID}/products/{id}", { params: { path: { ...path, id: product.id } }, body })
        : fetchClient.POST("/api/v1/businesses/{businessID}/products", { params: { path }, body })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" htmlFor="pr-name"><Input id="pr-name" required {...t("name")} /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="SKU" htmlFor="pr-sku"><Input id="pr-sku" {...t("sku")} /></Field>
          <Field label="Unit" htmlFor="pr-unit"><Input id="pr-unit" required {...t("unit")} /></Field>
        </div>
        <Field label="Kind" htmlFor="pr-kind"><Select id="pr-kind" {...t("kind")}><option value="product">Product</option><option value="service">Service</option></Select></Field>
        <Field label="VAT" htmlFor="pr-vat"><Select id="pr-vat" {...t("tax_rate_id")}><option value="">Default</option>{rates.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
        <Field label="Cost price" htmlFor="pr-cost" hint="Excluding VAT"><Input id="pr-cost" inputMode="decimal" {...t("cost")} /></Field>
        <Field label="Sale price" htmlFor="pr-sale" hint="Excluding VAT"><Input id="pr-sale" inputMode="decimal" {...t("sale")} /></Field>
        <Field label="Income account" htmlFor="pr-inc"><Select id="pr-inc" {...t("income_account_id")}><option value="">Default</option>{accounts.filter((a) => a.type === "revenue").map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</Select></Field>
        <Field label="Expense account" htmlFor="pr-exp"><Select id="pr-exp" {...t("expense_account_id")}><option value="">Default</option>{accounts.filter((a) => a.type === "expense" || a.subtype === "inventory").map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</Select></Field>
      </div>
      {product && <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" className="size-4" checked={v.is_active} onChange={(e) => setV({ ...v, is_active: e.target.checked })} /> Active</label>}
    </FormDialog>
  );
}
