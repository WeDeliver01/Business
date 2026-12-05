"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/input";
import { fetchClient } from "@/lib/api/client";
import { money, parseCents, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz } from "@/lib/hooks/business";
import { useAccounts } from "@/lib/hooks/lookups";
import { cn } from "@/lib/utils";

type Row = { account_id: string; description: string; debit: string; credit: string };
const blank = (): Row => ({ account_id: "", description: "", debit: "", credit: "" });

/**
 * A manual journal: at least two lines whose debits equal their credits. The API refuses an
 * unbalanced entry too; the running difference here only saves the round trip.
 */
export function JournalDialog({ onClose }: { onClose: () => void }) {
  const { businessID, path } = useBiz();
  const router = useRouter();
  const qc = useQueryClient();
  const accounts = (useAccounts().data?.data ?? []).filter((a) => a.is_active);
  const [entryDate, setEntryDate] = useState(today());
  const [description, setDescription] = useState("");
  const [reference, setReference] = useState("");
  const [rows, setRows] = useState<Row[]>([blank(), blank()]);
  const [busy, setBusy] = useState(false);
  const [key] = useState(() => crypto.randomUUID());

  const totals = useMemo(() => rows.reduce((t, r) => ({ dr: t.dr + (parseCents(r.debit) ?? 0), cr: t.cr + (parseCents(r.credit) ?? 0) }), { dr: 0, cr: 0 }), [rows]);
  const diff = totals.dr - totals.cr;
  const update = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const lines = rows.filter((r) => r.account_id && (parseCents(r.debit) || parseCents(r.credit)))
      .map((r) => ({ account_id: r.account_id, description: r.description, debit_cents: parseCents(r.debit) ?? 0, credit_cents: parseCents(r.credit) ?? 0 }));
    if (lines.length < 2) return toast.error("A journal needs at least two lines with an account and an amount");
    if (diff !== 0) return toast.error("Debits and credits must be equal");
    setBusy(true);
    try {
      const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/journal-entries", {
        params: { path }, body: { entry_date: entryDate, description, reference, idempotency_key: key, lines },
      });
      toast.success("Journal posted");
      qc.invalidateQueries();
      onClose();
      if (data) router.push(`/b/${businessID}/finance/transactions/${data.id}`);
    } catch (err) {
      applyApiError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent wide title="Manual journal" description="For adjustments that no document covers: accruals, corrections, reclassifications. Posted entries cannot be edited, only reversed.">
        <form onSubmit={submit} className="grid gap-5">
          <div className="grid gap-4 sm:grid-cols-[10rem_1fr_10rem]">
            <Field label="Date" htmlFor="j-date"><Input id="j-date" type="date" required value={entryDate} onChange={(e) => setEntryDate(e.target.value)} /></Field>
            <Field label="Description" htmlFor="j-desc"><Input id="j-desc" required value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Accrue December electricity" /></Field>
            <Field label="Reference" htmlFor="j-ref"><Input id="j-ref" value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[40rem] text-sm">
              <thead><tr className="text-left text-xs text-muted-foreground"><th className="pb-2 font-medium">Account</th><th className="pb-2 font-medium">Line note</th><th className="w-32 pb-2 text-right font-medium">Debit</th><th className="w-32 pb-2 text-right font-medium">Credit</th><th className="w-10" /></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td className="py-1 pr-2">
                      <Select aria-label={`Line ${i + 1} account`} value={r.account_id} onChange={(e) => update(i, { account_id: e.target.value })}>
                        <option value="">Choose an account</option>
                        {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
                      </Select>
                    </td>
                    <td className="py-1 pr-2"><Input aria-label={`Line ${i + 1} note`} value={r.description} onChange={(e) => update(i, { description: e.target.value })} /></td>
                    <td className="py-1 pr-2"><Input aria-label={`Line ${i + 1} debit`} inputMode="decimal" className="text-right tabular" value={r.debit} onChange={(e) => update(i, { debit: e.target.value, credit: e.target.value ? "" : r.credit })} /></td>
                    <td className="py-1 pr-2"><Input aria-label={`Line ${i + 1} credit`} inputMode="decimal" className="text-right tabular" value={r.credit} onChange={(e) => update(i, { credit: e.target.value, debit: e.target.value ? "" : r.debit })} /></td>
                    <td className="py-1">
                      <Button type="button" variant="ghost" size="icon" aria-label={`Remove line ${i + 1}`} disabled={rows.length <= 2} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}><Trash2 /></Button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t font-semibold">
                  <td className="pt-3"><Button type="button" variant="ghost" size="sm" onClick={() => setRows((rs) => [...rs, blank()])}><Plus /> Add line</Button></td>
                  <td className="pt-3 text-right text-muted-foreground">Totals</td>
                  <td className="tabular pt-3 text-right">{money(totals.dr)}</td>
                  <td className="tabular pt-3 text-right">{money(totals.cr)}</td>
                  <td />
                </tr>
              </tfoot>
            </table>
            <p className={cn("mt-2 text-right text-sm", diff === 0 ? "text-good" : "text-critical")}>
              {diff === 0 ? (totals.dr > 0 ? "Balanced" : "") : `Out of balance by ${money(Math.abs(diff))}`}
            </p>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={diff !== 0 || totals.dr === 0}>Post journal</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
