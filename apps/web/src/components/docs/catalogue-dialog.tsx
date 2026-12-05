"use client";
import { useState } from "react";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { Field, Input, Select } from "@/components/ui/input";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { parseCents } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";
import { useSuppliers, useTaxRates } from "@/lib/hooks/lookups";

/** A supplier's price for an item, linked to one of your products so offers can be compared. */
export function CatalogueDialog({ item, supplierId, onClose }: { item?: Schemas["SupplierProduct"] | null; supplierId?: string; onClose: () => void }) {
  const { path } = useBiz();
  const suppliers = (useSuppliers().data?.data ?? []).filter((s) => s.is_active);
  const products = $api.useQuery("get", "/api/v1/businesses/{businessID}/products", { params: { path } }).data?.data ?? [];
  const rates = (useTaxRates().data?.data ?? []).filter((r) => r.is_active);
  const amt = (c: number | null | undefined) => (c === null || c === undefined ? "" : (c / 100).toFixed(2));
  const [v, setV] = useState({
    supplier_id: item?.supplier_id ?? supplierId ?? "", product_id: item?.product_id ?? "", name: item?.name ?? "", supplier_sku: item?.supplier_sku ?? "", unit: item?.unit ?? "each",
    price: amt(item?.unit_price_cents), price_includes_vat: item?.price_includes_vat ?? false, tax_rate_id: item?.tax_rate_id ?? rates.find((r) => r.kind === "standard")?.id ?? "",
    min_order_qty: item ? String(Number(item.min_order_qty)) : "1", delivery: amt(item?.delivery_fee_cents ?? 0), free_over: amt(item?.free_delivery_over_cents),
    lead: item?.lead_time_days?.toString() ?? "", terms: item?.payment_terms_days?.toString() ?? "", in_stock: item?.in_stock ?? true, valid_until: item?.valid_until ?? "",
  });
  const price = parseCents(v.price);
  const body = {
    supplier_id: v.supplier_id, product_id: orNull(v.product_id), name: v.name, supplier_sku: orNull(v.supplier_sku), unit: v.unit, unit_price_cents: price,
    price_includes_vat: v.price_includes_vat, tax_rate_id: orNull(v.tax_rate_id), min_order_qty: v.min_order_qty || "1", delivery_fee_cents: parseCents(v.delivery) ?? 0,
    free_delivery_over_cents: v.free_over.trim() ? parseCents(v.free_over) : null, lead_time_days: v.lead ? Number(v.lead) : null, payment_terms_days: v.terms ? Number(v.terms) : null,
    in_stock: v.in_stock, valid_until: orNull(v.valid_until),
  };
  const t = (k: keyof typeof v) => ({ value: v[k] as string, onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value }) });
  return (
    <FormDialog wide title={item ? `Edit ${item.name}` : "Add a catalogue item"} success="Catalogue saved" onClose={onClose} disabled={price === null || !v.supplier_id}
      onSubmit={() => item
        ? fetchClient.PATCH("/api/v1/businesses/{businessID}/supplier-products/{id}", { params: { path: { ...path, id: item.id } }, body })
        : fetchClient.POST("/api/v1/businesses/{businessID}/supplier-products", { params: { path }, body })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Supplier" htmlFor="cp-sup"><Select id="cp-sup" required disabled={!!supplierId || !!item} {...t("supplier_id")}><option value="">Choose</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label="Your product" htmlFor="cp-prod" hint="Link it so offers from different suppliers compare"><Select id="cp-prod" {...t("product_id")}><option value="">Not linked</option>{products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        <Field label="Supplier's item name" htmlFor="cp-name"><Input id="cp-name" required {...t("name")} /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Their code" htmlFor="cp-sku"><Input id="cp-sku" {...t("supplier_sku")} /></Field>
          <Field label="Unit" htmlFor="cp-unit"><Input id="cp-unit" required {...t("unit")} placeholder="kg" /></Field>
        </div>
        <Field label="Price per unit" htmlFor="cp-price"><Input id="cp-price" inputMode="decimal" required {...t("price")} /></Field>
        <Field label="VAT" htmlFor="cp-vat"><Select id="cp-vat" {...t("tax_rate_id")}>{rates.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
        <Field label="Minimum order" htmlFor="cp-min"><Input id="cp-min" inputMode="decimal" {...t("min_order_qty")} /></Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Delivery fee" htmlFor="cp-del"><Input id="cp-del" inputMode="decimal" {...t("delivery")} /></Field>
          <Field label="Free delivery over" htmlFor="cp-free"><Input id="cp-free" inputMode="decimal" {...t("free_over")} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Field label="Lead time (days)" htmlFor="cp-lead"><Input id="cp-lead" inputMode="numeric" {...t("lead")} /></Field>
          <Field label="Pay in (days)" htmlFor="cp-terms"><Input id="cp-terms" inputMode="numeric" {...t("terms")} /></Field>
        </div>
        <Field label="Price valid until" htmlFor="cp-valid"><Input id="cp-valid" type="date" {...t("valid_until")} /></Field>
      </div>
      <div className="flex flex-wrap gap-6 text-sm font-medium">
        <label className="flex items-center gap-2"><input type="checkbox" className="size-4" checked={v.price_includes_vat} onChange={(e) => setV({ ...v, price_includes_vat: e.target.checked })} /> Price includes VAT</label>
        <label className="flex items-center gap-2"><input type="checkbox" className="size-4" checked={v.in_stock} onChange={(e) => setV({ ...v, in_stock: e.target.checked })} /> In stock</label>
      </div>
    </FormDialog>
  );
}
