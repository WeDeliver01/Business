"use client";
import { BookPlus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { FilterBar, FilterDate, FilterSelect } from "@/components/data/filter-bar";
import { SubNav } from "@/components/docs/sub-nav";
import { JournalDialog } from "@/components/forms/journal-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date, money, titleCase } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useAccounts, useCostCentres, useCustomers, useProjects, useSuppliers } from "@/lib/hooks/lookups";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

const keys = ["account_id", "project_id", "job_id", "cost_centre_id", "customer_id", "supplier_id", "tax_rate_id", "type", "subtype", "from", "to", "cash"] as const;

export default function TransactionsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const [journal, setJournal] = useState(false);
  const { values, set, query } = useFilters(keys);
  const accounts = useAccounts().data?.data ?? [];
  const customers = useCustomers().data?.data ?? [];
  const suppliers = useSuppliers().data?.data ?? [];
  const projects = useProjects().data?.data ?? [];
  const centres = useCostCentres().data?.data ?? [];
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/ledger", { params: { path, query } });
  const r = q.data;
  const lines = r?.lines ?? [];
  const single = !!values.account_id;

  // Name every filter the drill applied, so the reader knows exactly which rows make the figure.
  const chips: string[] = [];
  const name = <T extends { id: string; name: string }>(list: T[], id: string) => list.find((x) => x.id === id)?.name ?? "selected";
  if (values.customer_id) chips.push(`Customer: ${name(customers, values.customer_id)}`);
  if (values.supplier_id) chips.push(`Supplier: ${name(suppliers, values.supplier_id)}`);
  if (values.project_id) chips.push(`Project: ${name(projects, values.project_id)}`);
  if (values.cost_centre_id) chips.push(`Cost centre: ${name(centres, values.cost_centre_id)}`);
  if (values.job_id) chips.push("Job filter");
  if (values.tax_rate_id) chips.push("VAT rate filter");
  if (values.type) chips.push(`Type: ${values.type.split(",").map(titleCase).join(", ")}`);
  if (values.subtype) chips.push(`Category: ${values.subtype.split(",").map(titleCase).join(", ")}`);
  if (values.cash) chips.push("Entries touching a bank account");

  return (
    <>
      <PageHeader title="Transactions" description="The general ledger: every journal line, filtered by what you clicked. Totals here are the figures the reports show."
        actions={can("journals.post") && <Button variant="secondary" onClick={() => setJournal(true)}><BookPlus /> Manual journal</Button>} />
      <SubNav items={[{ href: "/finance/transactions", label: "Ledger lines", exact: true }, { href: "/finance/transactions/journals", label: "Journal entries" }]} />
      <FilterBar active={Object.keys(query).length > 0} onClear={() => set(Object.fromEntries(keys.map((k) => [k, ""])))}>
        <FilterSelect label="Account" value={values.account_id} onChange={(account_id) => set({ account_id })} className="min-w-64"
          options={[{ value: "", label: "All accounts" }, ...accounts.map((a) => ({ value: a.id, label: `${a.code} ${a.name}` }))]} />
        <FilterDate label="From" value={values.from || r?.from || ""} onChange={(from) => set({ from })} />
        <FilterDate label="To" value={values.to || r?.to || ""} onChange={(to) => set({ to })} />
      </FilterBar>
      {chips.length > 0 && <div className="-mt-2 mb-4 flex flex-wrap gap-2">{chips.map((c) => <Badge key={c} tone="accent">{c}</Badge>)}</div>}
      <ErrorNote error={q.error} className="mb-4" />
      {r && (
        <dl className="mb-4 grid grid-cols-2 gap-4 rounded-xl border bg-card p-5 shadow-ambient md:grid-cols-4">
          {[["Opening balance", r.opening_balance_cents], ["Debits", r.total_debit_cents], ["Credits", r.total_credit_cents], ["Closing balance", r.closing_balance_cents]].map(([k, v]) => (
            <div key={k as string}><dt className="text-xs text-muted-foreground">{k}</dt><dd className="tabular mt-1 text-lg font-semibold">{money(v as number)}</dd></div>
          ))}
          <p className="col-span-full text-xs text-muted-foreground">
            Balances are debit minus credit. {r.truncated && <span className="font-semibold text-warning">Showing the first rows only; narrow the dates to see all.</span>}
          </p>
        </dl>
      )}
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-72" /></div> : lines.length === 0 ? <Empty title="No ledger lines" body="Nothing is posted for these filters and dates." /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Date</TH><TH>Description</TH>{!single && <TH>Account</TH>}<TH>Source</TH><TH numeric>Debit</TH><TH numeric>Credit</TH>{single && <TH numeric>Balance</TH>}</TR></THead>
            <TBody>
              {lines.map((l) => (
                <TR key={l.line_id} className="relative">
                  <TD className="whitespace-nowrap">{date(l.entry_date)}</TD>
                  <TD>
                    <Link href={`/b/${businessID}/finance/transactions/${l.journal_entry_id}`} className="after:absolute after:inset-0 hover:underline">{l.line_description || l.entry_description}</Link>
                    {l.reference && <span className="block text-xs text-muted-foreground">{l.reference}</span>}
                  </TD>
                  {!single && <TD className="text-muted-foreground"><span className="tabular text-xs">{l.account_code}</span> {l.account_name}</TD>}
                  <TD className="capitalize text-muted-foreground">{l.source_type.replace(/_/g, " ")}</TD>
                  <TD numeric>{l.debit_cents ? money(l.debit_cents) : ""}</TD>
                  <TD numeric>{l.credit_cents ? money(l.credit_cents) : ""}</TD>
                  {single && <TD numeric className={cn("font-medium", l.running_balance_cents < 0 && "text-muted-foreground")}>{money(l.running_balance_cents)}</TD>}
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {journal && <JournalDialog onClose={() => setJournal(false)} />}
    </>
  );
}
