"use client";
import { useState } from "react";
import { PersonSelect } from "@/components/biz/people";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { Field, Input, Textarea } from "@/components/ui/input";
import { fetchClient, type Schemas } from "@/lib/api/client";
import { useBiz } from "@/lib/hooks/business";

type Rel = Schemas["Relationship"];
type Contact = Schemas["Contact"];

/** Edit what the business side owns about a customer. Billing terms change in Finance. */
export function RelationshipDialog({ rel, onClose }: { rel: Rel; onClose: () => void }) {
  const { path } = useBiz();
  const [v, setV] = useState({
    name: rel.name, email: rel.email ?? "", phone: rel.phone ?? "", delivery_address: rel.delivery_address ?? "", source: rel.source ?? "",
    tags: (rel.tags ?? []).join(", "), notes: rel.notes ?? "", owner: rel.owner_user_id ?? "",
  });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <FormDialog wide title={`Edit ${rel.name}`} description="Billing address, VAT number, payment terms and credit limits are kept by Finance." submitLabel="Save" success="Customer saved" onClose={onClose}
      onSubmit={() => fetchClient.PATCH("/api/v1/businesses/{businessID}/customers/{id}/relationship", {
        params: { path: { ...path, id: rel.id } },
        body: {
          name: v.name, email: v.email, phone: v.phone, delivery_address: v.delivery_address, source: v.source, notes: v.notes,
          tags: v.tags.split(",").map((t) => t.trim()).filter(Boolean), owner_user_id: orNull(v.owner),
        },
      })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" htmlFor="rl-name"><Input id="rl-name" required value={v.name} onChange={set("name")} /></Field>
        <Field label="Looked after by" htmlFor="rl-owner"><PersonSelect id="rl-owner" value={v.owner} onChange={(owner) => setV({ ...v, owner })} none="Nobody yet" /></Field>
        <Field label="Email" htmlFor="rl-email"><Input id="rl-email" type="email" value={v.email} onChange={set("email")} /></Field>
        <Field label="Phone" htmlFor="rl-phone"><Input id="rl-phone" type="tel" value={v.phone} onChange={set("phone")} /></Field>
        <Field label="Source" htmlFor="rl-src"><Input id="rl-src" value={v.source} onChange={set("source")} /></Field>
        <Field label="Tags" htmlFor="rl-tags" hint="Comma separated"><Input id="rl-tags" value={v.tags} onChange={set("tags")} /></Field>
      </div>
      <Field label="Delivery or site address" htmlFor="rl-addr"><Textarea id="rl-addr" rows={2} value={v.delivery_address} onChange={set("delivery_address")} /></Field>
      <Field label="Notes" htmlFor="rl-notes"><Textarea id="rl-notes" rows={3} value={v.notes} onChange={set("notes")} /></Field>
    </FormDialog>
  );
}

/** Add or edit a contact person at a customer. */
export function PersonDialog({ customerId, contact, onClose }: { customerId: string; contact?: Contact; onClose: () => void }) {
  const { path } = useBiz();
  const [v, setV] = useState({ name: contact?.name ?? "", role: contact?.role ?? "", email: contact?.email ?? "", phone: contact?.phone ?? "", is_primary: contact?.is_primary ?? false, notes: contact?.notes ?? "" });
  const set = (k: "name" | "role" | "email" | "phone" | "notes") => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <FormDialog title={contact ? `Edit ${contact.name}` : "Add a contact person"} submitLabel="Save" success="Contact saved" onClose={onClose}
      onSubmit={() => {
        const body = { name: v.name, role: orNull(v.role), email: orNull(v.email), phone: orNull(v.phone), is_primary: v.is_primary, notes: orNull(v.notes) };
        return contact
          ? fetchClient.PATCH("/api/v1/businesses/{businessID}/customer-contacts/{id}", { params: { path: { ...path, id: contact.id } }, body })
          : fetchClient.POST("/api/v1/businesses/{businessID}/customers/{id}/contacts", { params: { path: { ...path, id: customerId } }, body });
      }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" htmlFor="cp-name"><Input id="cp-name" required value={v.name} onChange={set("name")} /></Field>
        <Field label="Role" htmlFor="cp-role"><Input id="cp-role" value={v.role} onChange={set("role")} placeholder="Owner, accounts, site manager" /></Field>
        <Field label="Email" htmlFor="cp-email"><Input id="cp-email" type="email" value={v.email} onChange={set("email")} /></Field>
        <Field label="Phone" htmlFor="cp-phone"><Input id="cp-phone" type="tel" value={v.phone} onChange={set("phone")} /></Field>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.is_primary} onChange={(e) => setV({ ...v, is_primary: e.target.checked })} /> Primary contact</label>
      <Field label="Notes" htmlFor="cp-notes"><Input id="cp-notes" value={v.notes} onChange={set("notes")} /></Field>
    </FormDialog>
  );
}
