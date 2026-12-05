"use client";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/input";
import type { Schemas } from "@/lib/api/client";
import { date } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBusinessId } from "@/lib/hooks/business";
import { useBankAccounts } from "@/lib/hooks/lookups";
import { upload } from "@/lib/upload";

const columns = [["date_column", "Date"], ["description_column", "Description"], ["amount_column", "Amount (signed)"], ["debit_column", "Money out"],
  ["credit_column", "Money in"], ["reference_column", "Reference"], ["balance_column", "Balance"]] as const;

/**
 * Statement import. Columns are found from the header row in most South African bank exports;
 * the overrides are for unusual layouts. Duplicate lines are recognised by fingerprint and skipped,
 * so importing overlapping statements is safe.
 */
export function ImportDialog({ onClose, accountId }: { onClose: () => void; accountId?: string }) {
  const businessId = useBusinessId();
  const qc = useQueryClient();
  const banks = (useBankAccounts().data?.data ?? []).filter((b) => b.is_active);
  const [bank, setBank] = useState(accountId ?? "");
  const [file, setFile] = useState<File | null>(null);
  const [advanced, setAdvanced] = useState(false);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Schemas["Import"] | null>(null);
  const bankId = bank || banks[0]?.id || "";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    try {
      const fields: Record<string, string | Blob> = { file, bank_account_id: bankId };
      for (const [k, v] of Object.entries(mapping)) if (v.trim()) fields[k] = v.trim();
      setResult(await upload<Schemas["Import"]>(`/api/v1/businesses/${businessId}/bank-imports`, fields));
      qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Import a bank statement" description="CSV or OFX exports from any South African bank. The file is kept with the import for audit.">
        {result ? (
          <div className="grid gap-4">
            <div className="flex gap-3 rounded-xl bg-good-wash/60 p-4">
              <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-good" aria-hidden />
              <div className="text-sm">
                <p className="font-semibold">{result.rows_imported} new {result.rows_imported === 1 ? "line" : "lines"} imported into {result.bank_account_name}</p>
                <p className="text-muted-foreground">
                  {result.first_date && result.last_date ? `${date(result.first_date)} to ${date(result.last_date)}. ` : ""}
                  {result.rows_duplicate > 0 && `${result.rows_duplicate} already imported and skipped. `}
                  {result.rows_failed > 0 && `${result.rows_failed} could not be read.`}
                </p>
              </div>
            </div>
            {(result.errors ?? []).length > 0 && (
              <ul className="max-h-40 overflow-y-auto rounded-lg border p-3 text-sm">
                {(result.errors ?? []).map((er) => <li key={er.line}><span className="tabular text-muted-foreground">Line {er.line}:</span> {er.message}</li>)}
              </ul>
            )}
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={onClose}>Done</Button>
              {result.rows_imported > 0 && <Button asChild><a href={`/b/${businessId}/finance/banking/reconcile?bank_account_id=${result.bank_account_id}`}>Reconcile now</a></Button>}
            </div>
          </div>
        ) : (
          <form onSubmit={submit} className="grid gap-4">
            <Field label="Bank account" htmlFor="imp-bank">
              <Select id="imp-bank" value={bankId} onChange={(e) => setBank(e.target.value)} required>
                {banks.map((b) => <option key={b.id} value={b.id}>{b.name}{b.account_number_last4 ? ` (${b.account_number_last4})` : ""}</option>)}
              </Select>
            </Field>
            <Field label="Statement file" htmlFor="imp-file" hint="CSV or OFX, up to the upload limit">
              <Input id="imp-file" type="file" accept=".csv,.ofx,.txt" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="h-auto py-2" />
            </Field>
            <button type="button" onClick={() => setAdvanced((a) => !a)} aria-expanded={advanced}
              className="inline-flex items-center gap-1 justify-self-start text-sm font-medium text-muted-foreground hover:text-foreground">
              <ChevronDown className={advanced ? "size-4 rotate-180" : "size-4"} aria-hidden /> Column names (only if detection fails)
            </button>
            {advanced && (
              <div className="grid gap-3 sm:grid-cols-2">
                {columns.map(([k, label]) => (
                  <Field key={k} label={label} htmlFor={`imp-${k}`}>
                    <Input id={`imp-${k}`} value={mapping[k] ?? ""} onChange={(e) => setMapping((m) => ({ ...m, [k]: e.target.value }))} placeholder="Header text" />
                  </Field>
                ))}
                <Field label="Date format" htmlFor="imp-fmt" hint="Go layout, for example 02/01/2006">
                  <Input id="imp-fmt" value={mapping.date_format ?? ""} onChange={(e) => setMapping((m) => ({ ...m, date_format: e.target.value }))} />
                </Field>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
              <Button type="submit" loading={busy} disabled={!file || !bankId}>Import</Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
