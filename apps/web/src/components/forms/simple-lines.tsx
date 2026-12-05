"use client";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { money, parseCents } from "@/lib/format";

export type SimpleLine = { description: string; quantity: string; price: string };
export const blankLine = (): SimpleLine => ({ description: "", quantity: "1", price: "" });

/** Description, quantity and unit amount rows, for requests and quotes that are not yet in the ledger. */
export function SimpleLines({ lines, onChange, priceLabel = "Unit price" }: { lines: SimpleLine[]; onChange: (l: SimpleLine[]) => void; priceLabel?: string }) {
  const set = (i: number, patch: Partial<SimpleLine>) => onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const total = lines.reduce((s, l) => s + Math.round(Number(l.quantity) * (parseCents(l.price) ?? 0) || 0), 0);
  return (
    <div className="grid gap-2">
      <div className="hidden grid-cols-[1fr_6rem_8rem_2.25rem] gap-2 text-xs font-medium text-muted-foreground sm:grid"><span>Description</span><span>Quantity</span><span className="text-right">{priceLabel}</span><span /></div>
      {lines.map((l, i) => (
        <div key={i} className="grid grid-cols-[1fr_6rem_8rem_2.25rem] gap-2">
          <Input aria-label={`Line ${i + 1} description`} value={l.description} onChange={(e) => set(i, { description: e.target.value })} required />
          <Input aria-label={`Line ${i + 1} quantity`} inputMode="decimal" value={l.quantity} onChange={(e) => set(i, { quantity: e.target.value })} required />
          <Input aria-label={`Line ${i + 1} ${priceLabel}`} inputMode="decimal" className="tabular text-right" value={l.price} onChange={(e) => set(i, { price: e.target.value })} />
          <Button type="button" variant="ghost" size="icon" aria-label={`Remove line ${i + 1}`} disabled={lines.length === 1} onClick={() => onChange(lines.filter((_, j) => j !== i))}><Trash2 /></Button>
        </div>
      ))}
      <div className="flex items-center justify-between">
        <Button type="button" variant="ghost" size="sm" onClick={() => onChange([...lines, blankLine()])}><Plus /> Add line</Button>
        <span className="text-sm">Total <span className="tabular font-semibold">{money(total)}</span> <span className="text-xs text-muted-foreground">excl. VAT</span></span>
      </div>
    </div>
  );
}
