"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { FilterBar, FilterDate, FilterSelect } from "@/components/data/filter-bar";
import { ExpensesNav } from "@/components/docs/navs";
import { VoidDialog } from "@/components/docs/void-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient } from "@/lib/api/client";
import { date, money, parseCents, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useAccounts, useBankAccounts, useTaxRates } from "@/lib/hooks/lookups";
import { useFilters } from "@/lib/hooks/search-params";

const keys = ["kind", "from", "to"] as const;

export default function SpendPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const { values, set, query } = useFilters(keys);
  const [adding, setAdding] = useState(false);
  const [reversing, setReversing] = useState<string | null>(null);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/transactions", { params: { path, query } });
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader title="Expenses" description="Money spent or received without a bill or invoice: card purchases, bank fees, cash sales."
        actions={can("transactions.manage") && <Button onClick={() => setAdding(true)}><Plus /> Record transaction</Button>} />
      <ExpensesNav />
      <FilterBar active={Object.keys(query).length > 0} onClear={() => set({ kind: "", from: "", to: "" })}>
        <FilterSelect label="Type" value={values.kind} onChange={(kind) => set({ kind })} options={[{ value: "", label: "All" }, { value: "expense", label: "Spent" }, { value: "income", label: "Received" }]} />
        <FilterDate label="From" value={values.from} onChange={(from) => set({ from })} />
        <FilterDate label="To" value={values.to} onChange={(to) => set({ to })} />
      </FilterBar>
      <ErrorNote error={q.error} />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-60" /></div> : rows.length === 0 ? <Empty title="No transactions" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Date</TH><TH>Description</TH><TH>Account</TH><TH>Bank</TH><TH>Status</TH><TH numeric>VAT</TH><TH numeric>Amount</TH><TH /></TR></THead>
            <TBody>
              {rows.map((t) => (
                <TR key={t.id}>
                  <TD className="whitespace-nowrap">{date(t.txn_date)}</TD>
                  <TD>
                    <Link href={`/b/${businessID}/finance/transactions/${t.journal_entry_id}`} className="hover:underline">{t.description}</Link>
                    {t.contact_name && <span className="block text-xs text-muted-foreground">{t.contact_name}</span>}
                  </TD>
                  <TD className="text-muted-foreground">{t.account_name}</TD>
                  <TD className="text-muted-foreground">{t.bank_account_name}</TD>
                  <TD><StatusBadge status={t.status} /></TD>
                  <TD numeric className="text-muted-foreground">{money(t.tax_cents)}</TD>
                  <TD numeric className="font-medium">{money(t.kind === "expense" ? -t.total_cents : t.total_cents)}</TD>
                  <TD className="text-right">
                    {t.status === "posted" && can("transactions.manage") && <Button size="sm" variant="ghost" onClick={() => setReversing(t.id)}>Reverse</Button>}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {adding && <TransactionDialog onClose={() => setAdding(false)} />}
      <VoidDialog open={!!reversing} onOpenChange={(o) => !o && setReversing(null)} title="Reverse transaction" cta="Reverse"
        onConfirm={(reason, d) => fetchClient.POST("/api/v1/businesses/{businessID}/transactions/{id}/reverse", { params: { path: { ...path, id: reversing! } }, body: { reason, date: d } })} />
    </>
  );
}

function TransactionDialog({ onClose }: { onClose: () => void }) {
  const { path } = useBiz();
  const qc = useQueryClient();
  const accounts = useAccounts().data?.data ?? [];
  const banks = (useBankAccounts().data?.data ?? []).filter((b) => b.is_active);
  const rates = useTaxRates().data?.data ?? [];
  const [v, setV] = useState({ kind: "expense", txn_date: today(), bank_account_id: "", account_id: "", description: "", amount: "", tax_rate_id: "", contact_name: "", reference: "" });
  const [busy, setBusy] = useState(false);
  const up = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV({ ...v, [k]: e.target.value });
  const options = accounts.filter((a) => a.is_active && (v.kind === "expense" ? a.type === "expense" || a.subtype === "fixed_asset" : a.type === "revenue"));
  const cents = parseCents(v.amount);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Record a transaction" description="Posts straight to the ledger against the bank account. Amounts include VAT.">
        <form className="grid gap-4 sm:grid-cols-2"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await fetchClient.POST("/api/v1/businesses/{businessID}/transactions", { params: { path }, body: {
                kind: v.kind, txn_date: v.txn_date, bank_account_id: v.bank_account_id || banks[0]?.id, account_id: v.account_id, description: v.description,
                total_cents: cents ?? 0, tax_rate_id: v.tax_rate_id || undefined, contact_name: v.contact_name || undefined, reference: v.reference || undefined } });
              toast.success("Transaction posted");
              qc.invalidateQueries();
              onClose();
            } catch (err) {
              applyApiError(err);
            } finally {
              setBusy(false);
            }
          }}>
          <Field label="Type" htmlFor="t-kind"><Select id="t-kind" value={v.kind} onChange={up("kind")}><option value="expense">Money spent</option><option value="income">Money received</option></Select></Field>
          <Field label="Date" htmlFor="t-date"><Input id="t-date" type="date" value={v.txn_date} onChange={up("txn_date")} /></Field>
          <Field label="Description" htmlFor="t-desc" className="sm:col-span-2"><Input id="t-desc" required value={v.description} onChange={up("description")} /></Field>
          <Field label="Account" htmlFor="t-acc"><Select id="t-acc" required value={v.account_id} onChange={up("account_id")}><option value="">Choose</option>{options.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}</Select></Field>
          <Field label="Amount incl. VAT" htmlFor="t-amt"><Input id="t-amt" inputMode="decimal" required className="tabular" value={v.amount} onChange={up("amount")} /></Field>
          <Field label="Bank account" htmlFor="t-bank"><Select id="t-bank" value={v.bank_account_id || banks[0]?.id || ""} onChange={up("bank_account_id")}>{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select></Field>
          <Field label="VAT" htmlFor="t-vat"><Select id="t-vat" value={v.tax_rate_id} onChange={up("tax_rate_id")}><option value="">Default for the account</option>{rates.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
          <Field label="Paid to or received from" htmlFor="t-contact"><Input id="t-contact" value={v.contact_name} onChange={up("contact_name")} /></Field>
          <Field label="Reference" htmlFor="t-ref"><Input id="t-ref" value={v.reference} onChange={up("reference")} /></Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={!cents || !v.account_id}>Post {cents ? money(cents) : ""}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
