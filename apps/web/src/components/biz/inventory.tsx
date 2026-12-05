"use client";
import { useState } from "react";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { Field, Input, Select } from "@/components/ui/input";
import { fetchClient, type Schemas } from "@/lib/api/client";
import { useBiz } from "@/lib/hooks/business";
import { useProjects, useSuppliers } from "@/lib/hooks/lookups";

/** Quantities are decimal strings; show them without trailing zeros. */
export function qty(s: string | null | undefined): string {
  if (s == null || s === "") return "-";
  const n = Number(s);
  return Number.isFinite(n) ? n.toLocaleString("en-ZA", { maximumFractionDigits: 3 }) : s;
}

export const movementKinds = [
  ["receipt", "Received (not through a purchase order)"],
  ["issue", "Issued or used"],
  ["return", "Returned to stock"],
  ["adjustment", "Adjustment"],
  ["opening", "Opening balance"],
] as const;

/** Record a stock movement for one product. Quantities only; no ledger posting. */
export function MovementDialog({ items, productId, onClose }: { items: Pick<Schemas["Level"], "product_id" | "name" | "unit">[]; productId?: string; onClose: () => void }) {
  const { path } = useBiz();
  const projects = useProjects().data?.data ?? [];
  const [v, setV] = useState({ product: productId ?? items[0]?.product_id ?? "", kind: "issue", direction: "decrease", quantity: "", project: "", reason: "", on: "" });
  const item = items.find((i) => i.product_id === v.product);
  return (
    <FormDialog title="Record stock movement" description="Changes the quantity on hand only. Costs and stock value are not calculated." submitLabel="Record" success="Movement recorded" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/stock-movements", {
        params: { path },
        body: { product_id: v.product, kind: v.kind, quantity: v.quantity, direction: v.kind === "adjustment" ? v.direction : undefined, project_id: orNull(v.project), reason: orNull(v.reason), occurred_on: orNull(v.on) },
      })}>
      {!productId && (
        <Field label="Product" htmlFor="mv-prod"><Select id="mv-prod" value={v.product} onChange={(e) => setV({ ...v, product: e.target.value })}>{items.map((i) => <option key={i.product_id} value={i.product_id}>{i.name}</option>)}</Select></Field>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="What happened" htmlFor="mv-kind"><Select id="mv-kind" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{movementKinds.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select></Field>
        <Field label={`Quantity${item ? ` (${item.unit})` : ""}`} htmlFor="mv-qty"><Input id="mv-qty" required inputMode="decimal" value={v.quantity} onChange={(e) => setV({ ...v, quantity: e.target.value })} /></Field>
        {v.kind === "adjustment" && (
          <Field label="Direction" htmlFor="mv-dir"><Select id="mv-dir" value={v.direction} onChange={(e) => setV({ ...v, direction: e.target.value })}><option value="decrease">Decrease (damaged, lost)</option><option value="increase">Increase (found)</option></Select></Field>
        )}
        {(v.kind === "issue" || v.kind === "return") && (
          <Field label="For project" htmlFor="mv-proj"><Select id="mv-proj" value={v.project} onChange={(e) => setV({ ...v, project: e.target.value })}><option value="">None</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        )}
        <Field label="Date" htmlFor="mv-on" hint="Today if empty"><Input id="mv-on" type="date" value={v.on} onChange={(e) => setV({ ...v, on: e.target.value })} /></Field>
      </div>
      <Field label="Reason" htmlFor="mv-why" hint={v.kind === "adjustment" ? "Required for adjustments" : undefined}><Input id="mv-why" required={v.kind === "adjustment"} value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })} /></Field>
    </FormDialog>
  );
}

/** Reorder point, preferred supplier and whether a product is counted at all. */
export function StockSettingsDialog({ item, onClose }: { item: Schemas["InventoryItem"] | Schemas["Level"]; onClose: () => void }) {
  const { path } = useBiz();
  const suppliers = useSuppliers().data?.data ?? [];
  const [v, setV] = useState({ track: item.track_stock, point: item.reorder_point ?? "", qty: item.reorder_quantity ?? "", supplier: item.preferred_supplier_id ?? "", category: item.category ?? "" });
  return (
    <FormDialog title={`Stock settings: ${item.name}`} submitLabel="Save" success="Settings saved" onClose={onClose}
      onSubmit={() => fetchClient.PATCH("/api/v1/businesses/{businessID}/stock/{productID}/settings", {
        params: { path: { ...path, productID: item.product_id } },
        body: { track_stock: v.track, reorder_point: orNull(v.point), reorder_quantity: orNull(v.qty), clear_reorder: v.point === "" && !!item.reorder_point, preferred_supplier_id: orNull(v.supplier), category: orNull(v.category) },
      })}>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.track} onChange={(e) => setV({ ...v, track: e.target.checked })} /> Count this product in stock</label>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Reorder when at or below" htmlFor="ss-point"><Input id="ss-point" inputMode="decimal" value={v.point} onChange={(e) => setV({ ...v, point: e.target.value })} /></Field>
        <Field label="Usual order quantity" htmlFor="ss-qty"><Input id="ss-qty" inputMode="decimal" value={v.qty} onChange={(e) => setV({ ...v, qty: e.target.value })} /></Field>
        <Field label="Preferred supplier" htmlFor="ss-sup"><Select id="ss-sup" value={v.supplier} onChange={(e) => setV({ ...v, supplier: e.target.value })}><option value="">None</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label="Category" htmlFor="ss-cat"><Input id="ss-cat" value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })} /></Field>
      </div>
    </FormDialog>
  );
}
