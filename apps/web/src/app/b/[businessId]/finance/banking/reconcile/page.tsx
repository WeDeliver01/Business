"use client";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Ban, CheckCircle2, FileText, Link2, Tags } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { ExcludeDialog } from "@/components/banking/exclude-dialog";
import { FilterBar, FilterSelect } from "@/components/data/filter-bar";
import { BankingNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date, money, parseCents } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useAccounts, useBankAccounts, useCostCentres, useCustomers, useProjects, useSuppliers, useTaxRates } from "@/lib/hooks/lookups";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

type Line = Schemas["BankingTransaction"];
type ReconcileBody = Schemas["ReconcileInput"];

export default function ReconcilePage() {
  const { path } = useBiz();
  const can = useCan();
  const { values, set } = useFilters(["bank_account_id", "line"] as const);
  const banks = (useBankAccounts().data?.data ?? []).filter((b) => b.is_active);
  const bankId = values.bank_account_id || banks[0]?.id || "";
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/bank-transactions",
    { params: { path, query: { bank_account_id: bankId, status: "unreconciled", limit: 500 } } }, { enabled: !!bankId });
  // Oldest first: reconciling in date order keeps running balances meaningful.
  const lines = useMemo(() => [...(q.data?.data ?? [])].sort((a, b) => a.txn_date.localeCompare(b.txn_date)), [q.data]);
  const selected = lines.find((l) => l.id === values.line) ?? lines[0];
  const next = () => {
    const i = lines.findIndex((l) => l.id === selected?.id);
    set({ line: lines[i + 1]?.id ?? lines[i - 1]?.id ?? "" });
  };

  return (
    <>
      <PageHeader title="Banking" description="Explain each statement line once: match it to what is already recorded, or record what is missing." />
      <BankingNav />
      <FilterBar>
        <FilterSelect label="Bank account" value={bankId} onChange={(v) => set({ bank_account_id: v, line: "" })} options={banks.map((b) => ({ value: b.id, label: b.name }))} />
        {q.data && <p className="pb-2 text-sm text-muted-foreground">{lines.length} unreconciled, net <span className="tabular font-semibold text-foreground">{money(lines.reduce((s, l) => s + l.amount_cents, 0))}</span></p>}
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      {!bankId ? <Card><Empty title="No bank accounts" body="Add a bank account and import a statement first." /></Card>
        : q.isPending ? <Skeleton className="h-96" />
        : lines.length === 0 ? <Card><Empty icon={CheckCircle2} title="Everything is reconciled" body="Every imported line on this account is explained. Import a newer statement to continue." /></Card>
        : (
          <div className="grid gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
            <Card className="max-h-[70vh] overflow-y-auto lg:sticky lg:top-6">
              <ul role="listbox" aria-label="Unreconciled lines">
                {lines.map((l) => (
                  <li key={l.id} role="option" aria-selected={l.id === selected?.id}>
                    <button type="button" onClick={() => set({ line: l.id })}
                      className={cn("flex w-full items-start justify-between gap-3 border-b px-4 py-3 text-left text-sm transition-colors last:border-0 hover:bg-muted/60",
                        l.id === selected?.id && "bg-accent/50 hover:bg-accent/60")}>
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{l.description}</span>
                        <span className="text-xs text-muted-foreground">{date(l.txn_date)}{l.reference ? ` · ${l.reference}` : ""}</span>
                      </span>
                      <span className={cn("tabular shrink-0 font-semibold", l.amount_cents > 0 && "text-good")}>{money(l.amount_cents, { sign: true })}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
            {selected && <Workbench key={selected.id} line={selected} onDone={next} canManage={can("reconciliation.manage")} />}
          </div>
        )}
    </>
  );
}

function Workbench({ line, onDone, canManage }: { line: Line; onDone: () => void; canManage: boolean }) {
  const { path } = useBiz();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [excluding, setExcluding] = useState(false);
  const s = $api.useQuery("get", "/api/v1/businesses/{businessID}/bank-transactions/{id}/suggestions", { params: { path: { ...path, id: line.id } } });
  const sug = s.data;
  const inflow = line.amount_cents > 0;
  const docs = sug?.documents ?? [];
  const matches = sug?.ledger_matches ?? [];
  const defaultTab = matches.length ? "match" : docs.length ? "documents" : "categorise";

  async function reconcile(body: Omit<ReconcileBody, "bank_transaction_id">, msg: string) {
    setBusy(true);
    try {
      await fetchClient.POST("/api/v1/businesses/{businessID}/reconciliation", { params: { path }, body: { bank_transaction_id: line.id, ...body } as ReconcileBody });
      toast.success(msg);
      qc.invalidateQueries();
      onDone();
    } catch (err) {
      applyApiError(err);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="p-6">
      <div className="flex flex-wrap items-start justify-between gap-4 border-b pb-5">
        <div className="min-w-0">
          <p className="label-caps text-muted-foreground">{inflow ? "Money in" : "Money out"} · {date(line.txn_date)}</p>
          <h2 className="mt-1 break-words text-lg font-semibold">{line.description}</h2>
          {line.reference && <p className="text-sm text-muted-foreground">Reference {line.reference}</p>}
        </div>
        <div className="text-right">
          <p className={cn("tabular text-stats-number", inflow && "text-good")}>{money(line.amount_cents, { sign: true })}</p>
          {canManage && <Button variant="ghost" size="sm" onClick={() => setExcluding(true)}><Ban /> Exclude</Button>}
        </div>
      </div>
      {!canManage ? <p className="pt-5 text-sm text-muted-foreground">You can view this line. Reconciling needs the reconciliation permission.</p>
        : s.isPending ? <Skeleton className="mt-5 h-48" /> : (
        <Tabs defaultValue={defaultTab} className="pt-5">
          <TabsList>
            <TabsTrigger value="match"><Link2 className="size-4" /> Match{matches.length ? ` (${matches.length})` : ""}</TabsTrigger>
            <TabsTrigger value="documents"><FileText className="size-4" /> {inflow ? "Invoice" : "Bill"}{docs.length ? ` (${docs.length})` : ""}</TabsTrigger>
            <TabsTrigger value="categorise"><Tags className="size-4" /> Categorise</TabsTrigger>
            <TabsTrigger value="transfer"><ArrowLeftRight className="size-4" /> Transfer</TabsTrigger>
          </TabsList>
          <TabsContent value="match"><MatchTab line={line} candidates={matches} busy={busy} onSubmit={(ids) => reconcile({ action: "match", journal_line_ids: ids, method: "" }, "Matched")} /></TabsContent>
          <TabsContent value="documents"><DocumentsTab line={line} candidates={docs} busy={busy} onSubmit={(b) => reconcile(b, inflow ? "Receipt recorded" : "Payment recorded")} /></TabsContent>
          <TabsContent value="categorise"><CategoriseTab line={line} candidates={sug?.categories ?? []} busy={busy} onSubmit={(b) => reconcile(b, "Recorded")} /></TabsContent>
          <TabsContent value="transfer"><TransferTab line={line} busy={busy} onSubmit={(id) => reconcile({ action: "transfer", counterpart_bank_account_id: id, method: "" }, "Transfer recorded")} /></TabsContent>
        </Tabs>
      )}
      {excluding && <ExcludeDialog lineId={line.id} onClose={() => setExcluding(false)} onDone={onDone} />}
    </Card>
  );
}

function Score({ score, reason }: { score: number; reason: string }) {
  return <Badge tone={score >= 80 ? "good" : score >= 50 ? "warning" : "neutral"} title={reason}>{score >= 80 ? "strong" : score >= 50 ? "possible" : "weak"} match</Badge>;
}

function MatchTab({ line, candidates, busy, onSubmit }: { line: Line; candidates: Schemas["LedgerCandidate"][]; busy: boolean; onSubmit: (ids: string[]) => void }) {
  const [picked, setPicked] = useState<string[]>(() => (candidates[0] && candidates[0].amount_cents === line.amount_cents ? [candidates[0].journal_line_id] : []));
  const sum = candidates.filter((c) => picked.includes(c.journal_line_id)).reduce((s, c) => s + c.amount_cents, 0);
  if (!candidates.length) return <p className="py-6 text-sm text-muted-foreground">Nothing already in the ledger looks like this line. Record it from one of the other tabs.</p>;
  return (
    <div className="grid gap-3 pt-2">
      <p className="text-sm text-muted-foreground">Ledger entries on this bank account that are not yet matched. Pick the ones that make up this line.</p>
      <ul className="grid gap-2">
        {candidates.map((c) => (
          <li key={c.journal_line_id}>
            <label className={cn("flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm hover:bg-muted/50", picked.includes(c.journal_line_id) && "border-ring bg-accent/30")}>
              <input type="checkbox" className="mt-1 size-4 accent-[var(--color-primary)]" checked={picked.includes(c.journal_line_id)}
                onChange={(e) => setPicked((p) => (e.target.checked ? [...p, c.journal_line_id] : p.filter((x) => x !== c.journal_line_id)))} />
              <span className="min-w-0 flex-1">
                <span className="block font-medium">{c.description}</span>
                <span className="text-xs text-muted-foreground">{date(c.entry_date)} · {c.source_type.replace(/_/g, " ")}{c.reference ? ` · ${c.reference}` : ""} · {c.reason}</span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1"><span className="tabular font-semibold">{money(c.amount_cents, { sign: true })}</span><Score score={c.score} reason={c.reason} /></span>
            </label>
          </li>
        ))}
      </ul>
      <Footer label="Selected" amount={sum} target={line.amount_cents}>
        <Button loading={busy} disabled={picked.length === 0 || sum !== line.amount_cents} onClick={() => onSubmit(picked)}>Match</Button>
      </Footer>
    </div>
  );
}

function DocumentsTab({ line, candidates, busy, onSubmit }: { line: Line; candidates: Schemas["DocumentCandidate"][]; busy: boolean; onSubmit: (b: Omit<ReconcileBody, "bank_transaction_id">) => void }) {
  const inflow = line.amount_cents > 0;
  const target = Math.abs(line.amount_cents);
  const customers = useCustomers().data?.data ?? [];
  const suppliers = useSuppliers().data?.data ?? [];
  const first = candidates[0];
  const [contact, setContact] = useState(first?.contact_id ?? "");
  const [alloc, setAlloc] = useState<Record<string, string>>(() => (first ? { [first.id]: (Math.min(first.balance_cents, target) / 100).toFixed(2) } : {}));
  const shown = candidates.filter((c) => !contact || c.contact_id === contact);
  const allocated = Object.entries(alloc).filter(([id]) => shown.some((c) => c.id === id)).reduce((s, [, v]) => s + (parseCents(v) ?? 0), 0);
  const contacts = inflow ? customers : suppliers;

  function submit() {
    if (!contact) return toast.error(`Choose the ${inflow ? "customer" : "supplier"}`);
    const allocations = shown.filter((c) => (parseCents(alloc[c.id] ?? "") ?? 0) > 0)
      .map((c) => ({ ...(inflow ? { invoice_id: c.id } : { bill_id: c.id }), amount_cents: parseCents(alloc[c.id]!) ?? 0, document_number: c.number }));
    onSubmit({ action: inflow ? "receive_payment" : "make_payment", ...(inflow ? { customer_id: contact } : { supplier_id: contact }), allocations, method: "eft" } as Omit<ReconcileBody, "bank_transaction_id">);
  }

  return (
    <div className="grid gap-3 pt-2">
      <p className="text-sm text-muted-foreground">
        Records a {inflow ? "receipt from a customer" : "payment to a supplier"} for the full amount. Allocate it to open {inflow ? "invoices" : "bills"}; anything unallocated stays on account as {inflow ? "a credit" : "a prepayment"}.
      </p>
      <Field label={inflow ? "Customer" : "Supplier"} htmlFor="rc-contact" className="max-w-sm">
        <Select id="rc-contact" value={contact} onChange={(e) => setContact(e.target.value)}>
          <option value="">Choose</option>
          {contacts.filter((c) => c.is_active).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </Select>
      </Field>
      {shown.length === 0 ? <p className="text-sm text-muted-foreground">No open {inflow ? "invoices" : "bills"}{contact ? " for this contact" : ""}.</p> : (
        <ul className="grid gap-2">
          {shown.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{c.number}</span> <span className="text-muted-foreground">{c.contact_name}</span>
                <span className="block text-xs text-muted-foreground">Due {date(c.due_date)} · {c.reason}</span>
              </span>
              <Score score={c.score} reason={c.reason} />
              <span className="tabular w-28 text-right text-muted-foreground">{money(c.balance_cents)}</span>
              <Input aria-label={`Allocate to ${c.number}`} inputMode="decimal" className="tabular h-9 w-32 text-right" value={alloc[c.id] ?? ""}
                onChange={(e) => { setAlloc((a) => ({ ...a, [c.id]: e.target.value })); if (!contact) setContact(c.contact_id); }} placeholder="0.00" />
            </li>
          ))}
        </ul>
      )}
      <Footer label="Allocated" amount={allocated} target={target} allowUnder>
        <Button loading={busy} disabled={!contact || allocated > target} onClick={submit}>Record {inflow ? "receipt" : "payment"}</Button>
      </Footer>
    </div>
  );
}

function CategoriseTab({ line, candidates, busy, onSubmit }: { line: Line; candidates: Schemas["CategoryCandidate"][]; busy: boolean; onSubmit: (b: Omit<ReconcileBody, "bank_transaction_id">) => void }) {
  const inflow = line.amount_cents > 0;
  const accounts = (useAccounts().data?.data ?? []).filter((a) => a.is_active && (inflow ? ["revenue", "liability", "equity"] : ["expense", "asset", "liability"]).includes(a.type));
  const rates = (useTaxRates().data?.data ?? []).filter((r) => r.is_active);
  const centres = (useCostCentres().data?.data ?? []).filter((c) => c.is_active);
  const projects = useProjects().data?.data ?? [];
  // Suggestions have loaded before this tab renders, so the most-used category can seed the form.
  const [v, setV] = useState(() => {
    const c = candidates[0];
    return { account_id: c?.account_id ?? "", tax_rate_id: c?.tax_rate_id ?? "", contact_name: c?.contact_name ?? "", description: line.description, cost_centre_id: "", project_id: "" };
  });
  const rate = rates.find((r) => r.id === v.tax_rate_id);
  const gross = Math.abs(line.amount_cents);
  // VAT inclusive: tax = gross * r / (1 + r), rounded half away from zero, as the API computes it.
  const vat = rate ? Math.round((gross * rate.rate_bp) / (10000 + rate.rate_bp)) : 0;
  const nil = (x: string) => x || null;
  return (
    <div className="grid gap-4 pt-2">
      {candidates.length > 0 && (
        <div>
          <p className="mb-2 text-sm text-muted-foreground">Used before for similar lines:</p>
          <div className="flex flex-wrap gap-2">
            {candidates.map((c) => (
              <button key={c.account_id + c.tax_rate_id + (c.contact_name ?? "")} type="button"
                onClick={() => setV((x) => ({ ...x, account_id: c.account_id, tax_rate_id: c.tax_rate_id, contact_name: c.contact_name ?? "" }))}
                className={cn("rounded-full border px-3 py-1 text-sm hover:bg-muted", v.account_id === c.account_id && v.tax_rate_id === c.tax_rate_id && "border-ring bg-accent/40")}>
                {c.account_name}{c.contact_name ? ` · ${c.contact_name}` : ""} <span className="text-xs text-muted-foreground">×{c.times_used}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Account" htmlFor="ct-acc">
          <Select id="ct-acc" value={v.account_id} onChange={(e) => setV({ ...v, account_id: e.target.value })}>
            <option value="">Choose an account</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.code} {a.name}</option>)}
          </Select>
        </Field>
        <Field label="VAT" htmlFor="ct-vat" hint={rate && vat ? `Includes ${money(vat)} VAT` : undefined}>
          <Select id="ct-vat" value={v.tax_rate_id} onChange={(e) => setV({ ...v, tax_rate_id: e.target.value })}>
            <option value="">No VAT</option>
            {rates.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
        </Field>
        <Field label={inflow ? "Received from" : "Paid to"} htmlFor="ct-contact"><Input id="ct-contact" value={v.contact_name} onChange={(e) => setV({ ...v, contact_name: e.target.value })} /></Field>
        <Field label="Description" htmlFor="ct-desc"><Input id="ct-desc" value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></Field>
        {centres.length > 0 && (
          <Field label="Cost centre" htmlFor="ct-cc">
            <Select id="ct-cc" value={v.cost_centre_id} onChange={(e) => setV({ ...v, cost_centre_id: e.target.value })}>
              <option value="">None</option>{centres.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
        )}
        {projects.length > 0 && (
          <Field label="Project" htmlFor="ct-proj">
            <Select id="ct-proj" value={v.project_id} onChange={(e) => setV({ ...v, project_id: e.target.value })}>
              <option value="">None</option>{projects.filter((p) => p.status === "active").map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
        )}
      </div>
      <div className="flex justify-end">
        <Button loading={busy} disabled={!v.account_id} onClick={() => onSubmit({
          action: "categorize", account_id: v.account_id, tax_rate_id: nil(v.tax_rate_id), contact_name: nil(v.contact_name), description: v.description,
          cost_centre_id: nil(v.cost_centre_id), project_id: nil(v.project_id), method: "",
        })}>Record {inflow ? "income" : "expense"} of {money(gross)}</Button>
      </div>
    </div>
  );
}

function TransferTab({ line, busy, onSubmit }: { line: Line; busy: boolean; onSubmit: (id: string) => void }) {
  const others = (useBankAccounts().data?.data ?? []).filter((b) => b.is_active && b.id !== line.bank_account_id);
  const [to, setTo] = useState(others[0]?.id ?? "");
  if (!others.length) return <p className="py-6 text-sm text-muted-foreground">There is no other bank account to transfer to or from.</p>;
  return (
    <div className="grid gap-4 pt-2">
      <p className="text-sm text-muted-foreground">Money moving between the business&apos;s own accounts. No income or expense is recorded. When the other account&apos;s statement is imported, match its line to this transfer.</p>
      <Field label={line.amount_cents > 0 ? "Came from" : "Went to"} htmlFor="tr-acc" className="max-w-sm">
        <Select id="tr-acc" value={to} onChange={(e) => setTo(e.target.value)}>{others.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</Select>
      </Field>
      <div className="flex justify-end"><Button loading={busy} disabled={!to} onClick={() => onSubmit(to)}>Record transfer</Button></div>
    </div>
  );
}

function Footer({ label, amount, target, allowUnder, children }: { label: string; amount: number; target: number; allowUnder?: boolean; children: React.ReactNode }) {
  const ok = amount === target || (allowUnder && amount < target);
  return (
    <div className="mt-2 flex flex-wrap items-center justify-between gap-3 border-t pt-4">
      <p className="text-sm">
        {label} <span className="tabular font-semibold">{money(amount)}</span> of <span className="tabular">{money(target)}</span>
        {!ok && <span className="ml-2 text-critical">{amount > target ? "over by" : "short by"} {money(Math.abs(target - amount))}</span>}
        {ok && allowUnder && amount < target && <span className="ml-2 text-muted-foreground">{money(target - amount)} left on account</span>}
      </p>
      {children}
    </div>
  );
}
