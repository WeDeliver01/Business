"use client";
import { Plus, Trash2 } from "lucide-react";
import { type Control, type UseFormRegister, useFieldArray, useWatch } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { money, parseCents } from "@/lib/format";
import { useAccounts, useTaxRates } from "@/lib/hooks/lookups";

export type LineValues = { description: string; quantity: string; unit_price: string; account_id: string; tax_rate_id: string };
export type DocValues = { lines: LineValues[]; prices_include_tax: boolean };

export const emptyLine = (account_id = "", tax_rate_id = ""): LineValues => ({ description: "", quantity: "1", unit_price: "", account_id, tax_rate_id });

/** Rounds half away from zero, as the ledger does. */
const round = (x: number) => Math.sign(x) * Math.round(Math.abs(x));

/** Preview of a line using the API's arithmetic: cents, half away from zero, VAT per line. */
export function previewLine(l: LineValues, rateBp: number, inclusive: boolean) {
  const qty = Number(l.quantity);
  const price = parseCents(l.unit_price ?? "") ?? 0;
  if (!Number.isFinite(qty)) return { subtotal: 0, tax: 0, total: 0 };
  const gross = round(qty * price);
  if (inclusive) {
    const tax = round((gross * rateBp) / (10000 + rateBp));
    return { subtotal: gross - tax, tax, total: gross };
  }
  const tax = round((gross * rateBp) / 10000);
  return { subtotal: gross, tax, total: gross + tax };
}

export function toApiLines(lines: LineValues[]) {
  return lines.map((l) => ({
    description: l.description,
    quantity: l.quantity,
    unit_price_cents: parseCents(l.unit_price) ?? 0,
    account_id: l.account_id || undefined,
    tax_rate_id: l.tax_rate_id || undefined,
  }));
}

/**
 * Line items for invoices and bills. kind picks which accounts are offered: revenue for sales,
 * expenses and assets for purchases.
 */
export function LineItems({ control, register, kind, errors }: {
  control: Control<DocValues>;
  register: UseFormRegister<DocValues>;
  kind: "sales" | "purchases";
  errors?: Record<string, { message?: string } | undefined>;
}) {
  const { fields, append, remove } = useFieldArray({ control, name: "lines" });
  const lines = useWatch({ control, name: "lines" }) ?? [];
  const inclusive = useWatch({ control, name: "prices_include_tax" }) ?? false;
  const accounts = (useAccounts().data?.data ?? []).filter((a) =>
    a.is_active && (kind === "sales" ? a.type === "revenue" : a.type === "expense" || a.subtype === "fixed_asset" || a.subtype === "inventory"));
  const rates = (useTaxRates().data?.data ?? []).filter((r) => r.is_active);
  const rateOf = (id: string) => rates.find((r) => r.id === id)?.rate_bp ?? 0;
  const totals = lines.reduce((t, l) => {
    const p = previewLine(l, rateOf(l.tax_rate_id), inclusive);
    return { subtotal: t.subtotal + p.subtotal, tax: t.tax + p.tax, total: t.total + p.total };
  }, { subtotal: 0, tax: 0, total: 0 });

  return (
    <div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[760px] text-sm">
          <thead>
            <tr className="text-left">
              {["Description", "Account", "Qty", "Unit price", "VAT", "Amount", ""].map((h, i) => (
                <th key={i} scope="col" className={`label-caps pb-2 text-[11px] text-muted-foreground ${i >= 2 && i <= 5 ? "text-right" : ""}`}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {fields.map((f, i) => {
              const p = previewLine(lines[i] ?? emptyLine(), rateOf(lines[i]?.tax_rate_id ?? ""), inclusive);
              const err = (k: string) => errors?.[`lines.${i}.${k}`]?.message;
              return (
                <tr key={f.id} className="align-top">
                  <td className="py-1.5 pr-2">
                    <Input aria-label={`Line ${i + 1} description`} aria-invalid={!!err("description")} {...register(`lines.${i}.description`)} />
                    {err("description") && <p className="mt-1 text-xs text-critical">{err("description")}</p>}
                  </td>
                  <td className="w-52 py-1.5 pr-2">
                    <Select aria-label={`Line ${i + 1} account`} {...register(`lines.${i}.account_id`)}>
                      <option value="">Default account</option>
                      {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
                    </Select>
                  </td>
                  <td className="w-20 py-1.5 pr-2"><Input aria-label={`Line ${i + 1} quantity`} inputMode="decimal" className="tabular text-right" {...register(`lines.${i}.quantity`)} /></td>
                  <td className="w-32 py-1.5 pr-2">
                    <Input aria-label={`Line ${i + 1} unit price`} inputMode="decimal" placeholder="0.00" className="tabular text-right" aria-invalid={!!err("unit_price_cents")} {...register(`lines.${i}.unit_price`)} />
                  </td>
                  <td className="w-36 py-1.5 pr-2">
                    <Select aria-label={`Line ${i + 1} VAT rate`} {...register(`lines.${i}.tax_rate_id`)}>
                      <option value="">Default rate</option>
                      {rates.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </Select>
                  </td>
                  <td className="tabular w-32 py-3.5 text-right font-medium">{money(inclusive ? p.total : p.subtotal)}</td>
                  <td className="w-10 py-1.5 pl-1">
                    <Button type="button" variant="ghost" size="icon" onClick={() => remove(i)} disabled={fields.length === 1} aria-label={`Remove line ${i + 1}`}><Trash2 /></Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex flex-wrap items-start justify-between gap-6">
        <Button type="button" variant="secondary" size="sm" onClick={() => append(emptyLine(lines.at(-1)?.account_id, lines.at(-1)?.tax_rate_id))}><Plus /> Add line</Button>
        <dl className="grid min-w-64 gap-1.5 text-sm">
          <div className="flex justify-between gap-8"><dt className="text-muted-foreground">Subtotal</dt><dd className="tabular">{money(totals.subtotal)}</dd></div>
          <div className="flex justify-between gap-8"><dt className="text-muted-foreground">VAT</dt><dd className="tabular">{money(totals.tax)}</dd></div>
          <div className="flex justify-between gap-8 border-t pt-1.5 font-semibold"><dt>Total</dt><dd className="tabular">{money(totals.total)}</dd></div>
          <p className="text-xs text-muted-foreground">The ledger recalculates and rounds each line when it posts.</p>
        </dl>
      </div>
    </div>
  );
}
