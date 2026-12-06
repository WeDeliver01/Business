"use client";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { FormDialog } from "@/components/forms/form-dialog";
import { Button } from "@/components/ui/button";
import { Field, Input, Select } from "@/components/ui/input";
import { fetchClient, type Schemas } from "@/lib/api/client";
import { money, parseCents, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useBusiness } from "@/lib/hooks/business";
import { useAccounts, useBankAccounts, useCustomers, useTaxRates } from "@/lib/hooks/lookups";

type Account = Schemas["MoneyAccount"];

const cents = (s: string) => (s.trim() ? parseCents(s) : null);

/** The account money usually moves through: the first current or cheque account, then cash on hand. */
const everyday = <T extends { id: string; account_type: string }>(list: T[]) =>
  list.find((a) => a.account_type === "current") ?? list.find((a) => a.account_type === "cash") ?? list[0];

/**
 * Money received: an amount, the account it went into, where it came from (an income source) and
 * who paid. Posts a direct income entry. A new income source can be added without leaving.
 */
export function IncomeDialog({ onClose, accountId }: { onClose: () => void; accountId?: string }) {
  const { path } = useBiz();
  const qc = useQueryClient();
  const { data: biz } = useBusiness();
  const banks = (useBankAccounts().data?.data ?? []).filter((b) => b.is_active && b.account_type !== "credit_card");
  const sources = (useAccounts().data?.data ?? []).filter((a) => a.is_active && a.type === "revenue");
  const customers = useCustomers().data?.data ?? [];
  const none = (useTaxRates().data?.data ?? []).find((r) => r.code === "NONE");
  const vat = !!biz?.vat_registered;
  const [v, setV] = useState({ amount: "", date: today(), bank: accountId ?? "", source: "", from: "", description: "", reference: "", vatIncluded: true });
  const [adding, setAdding] = useState(false);
  const [newSource, setNewSource] = useState("");
  const bank = v.bank || everyday(banks)?.id || "";
  const source = v.source || sources.find((s) => s.subtype === "revenue")?.id || "";
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });

  const addSource = async () => {
    if (!newSource.trim()) return;
    try {
      const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/money/income-sources", { params: { path }, body: { name: newSource.trim(), other: false } });
      await qc.invalidateQueries();
      if (data) setV((x) => ({ ...x, source: data.account_id }));
      setNewSource("");
      setAdding(false);
      toast.success(`Income source "${data?.name}" added`);
    } catch (err) {
      applyApiError(err);
    }
  };

  return (
    <FormDialog wide title="Record income" description="Money the business received, such as a sale, a fee, a grant or interest." submitLabel="Record income"
      success="Income recorded" onClose={onClose} disabled={!bank || !source}
      onSubmit={() => {
        const amt = cents(v.amount);
        if (!amt || amt <= 0) return Promise.reject({ fields: { amount: "enter an amount like 2500.00" } });
        const customer = customers.find((c) => c.name.toLowerCase() === v.from.trim().toLowerCase());
        const sourceName = sources.find((s) => s.id === source)?.name ?? "Income";
        return fetchClient.POST("/api/v1/businesses/{businessID}/transactions", {
          params: { path },
          body: {
            kind: "income", txn_date: v.date, bank_account_id: bank, account_id: source, total_cents: amt,
            description: v.description.trim() || (v.from.trim() ? `${sourceName} from ${v.from.trim()}` : sourceName),
            contact_name: v.from.trim() || null, customer_id: customer?.id ?? null, reference: v.reference.trim() || null,
            tax_rate_id: vat && !v.vatIncluded && none ? none.id : null,
          },
        });
      }}>
      {banks.length === 0 && <p className="rounded-lg bg-warning-wash/60 px-4 py-3 text-sm">Add an account first, so the money has somewhere to go.</p>}
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Amount (R)" htmlFor="in-amt"><Input id="in-amt" required inputMode="decimal" placeholder="0.00" value={v.amount} onChange={set("amount")} autoFocus /></Field>
        <Field label="Received on" htmlFor="in-date"><Input id="in-date" type="date" required value={v.date} onChange={set("date")} /></Field>
        <Field label="Paid into" htmlFor="in-bank">
          <Select id="in-bank" value={bank} onChange={set("bank")}>{banks.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Income source" htmlFor="in-src" hint="What the money was for. Reports group income by source.">
          {adding ? (
            <div className="flex gap-2">
              <Input id="in-src" value={newSource} onChange={(e) => setNewSource(e.target.value)} placeholder="Consulting" autoFocus
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addSource(); } }} />
              <Button type="button" variant="secondary" onClick={addSource}>Add</Button>
            </div>
          ) : (
            <Select id="in-src" value={source} onChange={(e) => (e.target.value === "__new" ? setAdding(true) : setV({ ...v, source: e.target.value }))}>
              {sources.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              <option value="__new">+ Add a new income source</option>
            </Select>
          )}
        </Field>
        <Field label="Received from" htmlFor="in-from" hint="A customer or anyone else. Optional.">
          <Input id="in-from" list="in-customers" value={v.from} onChange={set("from")} placeholder="Who paid" />
          <datalist id="in-customers">{customers.map((c) => <option key={c.id} value={c.name} />)}</datalist>
        </Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Description" htmlFor="in-desc"><Input id="in-desc" value={v.description} onChange={set("description")} placeholder="Optional" /></Field>
        <Field label="Reference" htmlFor="in-ref"><Input id="in-ref" value={v.reference} onChange={set("reference")} placeholder="Optional" /></Field>
      </div>
      {vat && (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={v.vatIncluded} onChange={(e) => setV({ ...v, vatIncluded: e.target.checked })} />
          The amount includes VAT at the standard rate
        </label>
      )}
      <p className="text-xs text-muted-foreground">Invoiced sales are recorded when the customer pays the invoice. Use this for money that has no invoice.</p>
    </FormDialog>
  );
}

/** Moves money between two of the business's accounts. Income and expenses do not change. */
export function TransferDialog({ onClose, fromId }: { onClose: () => void; fromId?: string }) {
  const { path } = useBiz();
  const accounts = (useBankAccounts().data?.data ?? []).filter((b) => b.is_active);
  const [v, setV] = useState({ from: fromId ?? "", to: "", amount: "", date: today(), note: "" });
  const from = v.from || everyday(accounts)?.id || "";
  const to = v.to || accounts.find((a) => a.id !== from)?.id || "";
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const opt = (a: (typeof accounts)[number]) => <option key={a.id} value={a.id}>{a.name}</option>;
  return (
    <FormDialog title="Move money" description="Between your own accounts: to savings, into an investment, cash into the bank, or paying off a card."
      submitLabel="Move money" success="Money moved" onClose={onClose} disabled={accounts.length < 2}
      onSubmit={() => {
        const amt = cents(v.amount);
        if (!amt || amt <= 0) return Promise.reject({ fields: { amount: "enter an amount like 1000.00" } });
        return fetchClient.POST("/api/v1/businesses/{businessID}/money/transfers", {
          params: { path }, body: { date: v.date, from_account_id: from, to_account_id: to, amount_cents: amt, description: v.note.trim() || null },
        });
      }}>
      {accounts.length < 2 && <p className="rounded-lg bg-warning-wash/60 px-4 py-3 text-sm">You need two accounts to move money between them.</p>}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="From" htmlFor="tf-from"><Select id="tf-from" value={from} onChange={set("from")}>{accounts.map(opt)}</Select></Field>
        <Field label="To" htmlFor="tf-to"><Select id="tf-to" value={to} onChange={set("to")}>{accounts.filter((a) => a.id !== from).map(opt)}</Select></Field>
        <Field label="Amount (R)" htmlFor="tf-amt"><Input id="tf-amt" required inputMode="decimal" placeholder="0.00" value={v.amount} onChange={set("amount")} /></Field>
        <Field label="Date" htmlFor="tf-date"><Input id="tf-date" type="date" required value={v.date} onChange={set("date")} /></Field>
      </div>
      <Field label="Note" htmlFor="tf-note"><Input id="tf-note" value={v.note} onChange={set("note")} placeholder="Optional" /></Field>
    </FormDialog>
  );
}

const reasonsFor = (type: string): [string, string][] =>
  type === "credit_card" ? [["fees", "Fees or interest charged"], ["correction", "Correcting the balance"]]
    : type === "investment" ? [["investment_return", "Growth or loss in value"], ["fees", "Fees charged"], ["correction", "Correcting the balance"]]
      : [["interest", "Interest earned"], ["fees", "Bank fees charged"], ["correction", "Correcting the balance"]];

/**
 * Brings an account to the balance on the statement or app. Only the difference is posted, to
 * interest received, investment gains and losses, bank charges, or opening balance equity.
 */
export function BalanceDialog({ account, onClose }: { account: Account; onClose: () => void }) {
  const { path } = useBiz();
  const card = account.account_type === "credit_card";
  const reasons = reasonsFor(account.account_type);
  const [v, setV] = useState({ balance: "", date: today(), reason: reasons[0]![0], note: "" });
  const target = cents(v.balance);
  const diff = target === null ? null : target - account.balance_cents;
  return (
    <FormDialog title={`Update ${account.name}`} description={`${card ? "Owed" : "Balance"} in the books now: ${money(account.balance_cents)}.`}
      submitLabel="Update balance" success="Balance updated" onClose={onClose}
      onSubmit={() => {
        if (target === null) return Promise.reject({ fields: { balance: "enter the balance like 15250.00" } });
        return fetchClient.POST("/api/v1/businesses/{businessID}/money/balance-updates", {
          params: { path }, body: { account_id: account.id, date: v.date, balance_cents: target, reason: v.reason, note: v.note.trim() || null },
        });
      }}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={card ? "Amount owed now (R)" : "Balance now (R)"} htmlFor="bu-bal"><Input id="bu-bal" required inputMode="decimal" placeholder="0.00" value={v.balance} onChange={(e) => setV({ ...v, balance: e.target.value })} autoFocus /></Field>
        <Field label="As at" htmlFor="bu-date"><Input id="bu-date" type="date" required value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} /></Field>
      </div>
      <Field label="Why it changed" htmlFor="bu-why">
        <Select id="bu-why" value={v.reason} onChange={(e) => setV({ ...v, reason: e.target.value })}>{reasons.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</Select>
      </Field>
      <Field label="Note" htmlFor="bu-note"><Input id="bu-note" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} placeholder="Optional" /></Field>
      {diff !== null && diff !== 0 && (
        <p className="rounded-lg bg-muted px-4 py-3 text-sm">
          This records a {diff > 0 ? "rise" : "drop"} of <span className="font-semibold tabular">{money(Math.abs(diff))}</span>.
          {" "}Spending and money received should be recorded as expenses and income instead, so they show up in your reports.
        </p>
      )}
    </FormDialog>
  );
}
