"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useEmployees } from "@/components/biz/team";
import { FormDialog, keepOpen, orNull } from "@/components/forms/form-dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { parseCents, today } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useSuppliers } from "@/lib/hooks/lookups";

export const assetStatuses = ["planned", "active", "in_maintenance", "retired", "disposed", "written_off"] as const;
export const assetConditions = ["new", "good", "fair", "poor", "broken"] as const;
export const assetCategories = ["equipment", "vehicle", "it", "furniture", "tools", "machinery", "property", "other"];

/** Register or edit an operational asset. The link to a fixed asset in the books is optional. */
export function AssetDialog({ asset, onClose }: { asset?: Schemas["AssetDetail"]; onClose: () => void }) {
  const { businessID, path } = useBiz();
  const router = useRouter();
  const can = useCan();
  const people = (useEmployees().data?.data ?? []).filter((e) => e.status !== "former");
  const suppliers = useSuppliers().data?.data ?? [];
  const fixed = $api.useQuery("get", "/api/v1/businesses/{businessID}/assets", { params: { path } }, { enabled: can("operations.view") }).data?.data ?? [];
  const [v, setV] = useState({
    name: asset?.name ?? "", tag: asset?.tag ?? "", category: asset?.category ?? "equipment", serial: asset?.serial_number ?? "", status: asset?.status ?? "active",
    condition: asset?.condition ?? "good", location: asset?.location ?? "", custodian: asset?.custodian_id ?? "", supplier: asset?.supplier_id ?? "",
    purchase_date: asset?.purchase_date ?? "", value: asset?.purchase_value_cents != null ? String(asset.purchase_value_cents / 100) : "",
    warranty: asset?.warranty_expires ?? "", interval: asset?.maintenance_interval_days != null ? String(asset.maintenance_interval_days) : "",
    next: asset?.next_maintenance_date ?? "", fixed: asset?.fixed_asset_id ?? "", notes: asset?.notes ?? "",
  });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <FormDialog wide title={asset ? `Edit ${asset.tag}` : "Register an asset"} description="The register tracks where equipment is, who holds it and its upkeep. Depreciation stays with the fixed asset in Finance."
      submitLabel={asset ? "Save" : "Register"} success={asset ? "Asset saved" : "Asset registered"} onClose={onClose}
      onSubmit={async () => {
        const body = {
          name: v.name, tag: orNull(v.tag), category: v.category, serial_number: orNull(v.serial), status: v.status, condition: orNull(v.condition), location: orNull(v.location),
          custodian_id: orNull(v.custodian), clear_custodian: !!asset?.custodian_id && v.custodian === "", supplier_id: orNull(v.supplier), purchase_date: orNull(v.purchase_date),
          purchase_value_cents: v.value.trim() ? parseCents(v.value) : null, warranty_expires: orNull(v.warranty),
          maintenance_interval_days: v.interval.trim() ? Number(v.interval) : null, next_maintenance_date: orNull(v.next), fixed_asset_id: orNull(v.fixed), notes: orNull(v.notes),
        };
        if (asset) {
          await fetchClient.PATCH("/api/v1/businesses/{businessID}/asset-register/{id}", { params: { path: { ...path, id: asset.id } }, body });
        } else {
          const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/asset-register", { params: { path }, body });
          if (data) {
            router.push(`/b/${businessID}/assets/${data.id}`);
            return keepOpen;
          }
        }
      }}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Name" htmlFor="as-name" className="sm:col-span-2"><Input id="as-name" required value={v.name} onChange={set("name")} placeholder="Toyota Hilux, Bosch drill, Dell laptop" /></Field>
        <Field label="Tag" htmlFor="as-tag" hint="Leave empty to number it"><Input id="as-tag" value={v.tag} onChange={set("tag")} /></Field>
        <Field label="Category" htmlFor="as-cat"><Select id="as-cat" value={v.category} onChange={set("category")}>{assetCategories.map((c) => <option key={c} value={c}>{c}</option>)}</Select></Field>
        <Field label="Serial or registration" htmlFor="as-serial"><Input id="as-serial" value={v.serial} onChange={set("serial")} /></Field>
        <Field label="Location" htmlFor="as-loc"><Input id="as-loc" value={v.location} onChange={set("location")} /></Field>
        <Field label="Held by" htmlFor="as-cust"><Select id="as-cust" value={v.custodian} onChange={set("custodian")}><option value="">Nobody</option>{people.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}</Select></Field>
        <Field label="Status" htmlFor="as-status"><Select id="as-status" value={v.status} onChange={set("status")}>{assetStatuses.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}</Select></Field>
        <Field label="Condition" htmlFor="as-cond"><Select id="as-cond" value={v.condition} onChange={set("condition")}>{assetConditions.map((s) => <option key={s} value={s}>{s}</option>)}</Select></Field>
        <Field label="Supplier" htmlFor="as-sup"><Select id="as-sup" value={v.supplier} onChange={set("supplier")}><option value="">None</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label="Purchased" htmlFor="as-pd"><Input id="as-pd" type="date" max={today()} value={v.purchase_date} onChange={set("purchase_date")} /></Field>
        <Field label="Purchase price (R)" htmlFor="as-val"><Input id="as-val" inputMode="decimal" value={v.value} onChange={set("value")} /></Field>
        <Field label="Warranty until" htmlFor="as-war"><Input id="as-war" type="date" value={v.warranty} onChange={set("warranty")} /></Field>
        <Field label="Service every (days)" htmlFor="as-int"><Input id="as-int" inputMode="numeric" value={v.interval} onChange={set("interval")} /></Field>
        <Field label="Next service" htmlFor="as-next"><Input id="as-next" type="date" value={v.next} onChange={set("next")} /></Field>
        {fixed.length > 0 && (
          <Field label="Fixed asset in the books" htmlFor="as-fa"><Select id="as-fa" value={v.fixed} onChange={set("fixed")}><option value="">Not linked</option>{fixed.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select></Field>
        )}
      </div>
      <Field label="Notes" htmlFor="as-notes"><Textarea id="as-notes" rows={2} value={v.notes} onChange={set("notes")} /></Field>
    </FormDialog>
  );
}

/** Log a service, repair or inspection. A cost here is a record only; the bill is posted in Finance. */
export function MaintenanceDialog({ assetId, onClose }: { assetId: string; onClose: () => void }) {
  const { path } = useBiz();
  const suppliers = useSuppliers().data?.data ?? [];
  const [v, setV] = useState({ kind: "service", description: "", on: today(), cost: "", supplier: "", condition: "" });
  return (
    <FormDialog title="Log maintenance" description="Moves the next service date on by the interval. Record the supplier's bill in Finance to post the cost." submitLabel="Log it" success="Maintenance logged" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/asset-register/{id}/maintenance", {
        params: { path: { ...path, id: assetId } },
        body: { kind: v.kind, description: v.description, performed_on: v.on, cost_cents: v.cost.trim() ? parseCents(v.cost) : null, supplier_id: orNull(v.supplier), condition: orNull(v.condition) },
      })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Type" htmlFor="mt-kind"><Select id="mt-kind" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{["service", "repair", "inspection", "calibration", "other"].map((k) => <option key={k} value={k}>{k}</option>)}</Select></Field>
        <Field label="Date" htmlFor="mt-on"><Input id="mt-on" type="date" max={today()} value={v.on} onChange={(e) => setV({ ...v, on: e.target.value })} /></Field>
        <Field label="Cost (R)" htmlFor="mt-cost"><Input id="mt-cost" inputMode="decimal" value={v.cost} onChange={(e) => setV({ ...v, cost: e.target.value })} /></Field>
        <Field label="Done by" htmlFor="mt-sup"><Select id="mt-sup" value={v.supplier} onChange={(e) => setV({ ...v, supplier: e.target.value })}><option value="">In house</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
        <Field label="Condition afterwards" htmlFor="mt-cond"><Select id="mt-cond" value={v.condition} onChange={(e) => setV({ ...v, condition: e.target.value })}><option value="">Unchanged</option>{assetConditions.map((c) => <option key={c} value={c}>{c}</option>)}</Select></Field>
      </div>
      <Field label="What was done" htmlFor="mt-desc"><Textarea id="mt-desc" rows={2} required value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></Field>
    </FormDialog>
  );
}
