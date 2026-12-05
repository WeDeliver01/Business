"use client";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/input";
import { fetchClient } from "@/lib/api/client";
import { money, parseCents, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz } from "@/lib/hooks/business";
import { useBankAccounts } from "@/lib/hooks/lookups";

/** Records a customer receipt or supplier payment against one document, posted through the ledger. */
export function PaymentDialog({ open, onOpenChange, kind, doc }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  kind: "invoice" | "bill";
  doc: { id: string; number: string; balance_cents: number; contact_id: string; contact_name: string };
}) {
  const { path } = useBiz();
  const qc = useQueryClient();
  const banks = (useBankAccounts().data?.data ?? []).filter((b) => b.is_active);
  const [amount, setAmount] = useState((doc.balance_cents / 100).toFixed(2));
  const [date, setDate] = useState(today());
  const [bank, setBank] = useState("");
  const [reference, setReference] = useState(doc.number);
  const [busy, setBusy] = useState(false);
  const cents = parseCents(amount);
  const bankId = bank || banks[0]?.id || "";

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!cents || cents <= 0) return toast.error("Enter an amount");
    setBusy(true);
    try {
      await fetchClient.POST("/api/v1/businesses/{businessID}/payments", {
        params: { path },
        body: {
          direction: kind === "invoice" ? "received" : "made",
          payment_date: date,
          bank_account_id: bankId,
          amount_cents: cents,
          reference,
          ...(kind === "invoice" ? { customer_id: doc.contact_id } : { supplier_id: doc.contact_id }),
          allocations: [kind === "invoice" ? { invoice_id: doc.id, amount_cents: cents } : { bill_id: doc.id, amount_cents: cents }],
        },
      });
      toast.success(`${money(cents)} recorded against ${doc.number}`);
      qc.invalidateQueries();
      onOpenChange(false);
    } catch (err) {
      applyApiError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={kind === "invoice" ? "Record a receipt" : "Record a payment"}
        description={`${doc.number} · ${doc.contact_name} · ${money(doc.balance_cents)} outstanding`}>
        <form onSubmit={submit} className="grid gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Amount" htmlFor="pay-amount"><Input id="pay-amount" inputMode="decimal" className="tabular" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
            <Field label="Date" htmlFor="pay-date"><Input id="pay-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          </div>
          <Field label="Bank account" htmlFor="pay-bank">
            <Select id="pay-bank" value={bankId} onChange={(e) => setBank(e.target.value)}>
              {banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </Select>
          </Field>
          <Field label="Reference" htmlFor="pay-ref"><Input id="pay-ref" value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={!bankId}>Record {cents ? money(cents) : ""}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
