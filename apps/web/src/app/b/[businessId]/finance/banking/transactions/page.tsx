"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, RotateCcw, Unlink } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { ExcludeDialog } from "@/components/banking/exclude-dialog";
import { FilterBar, FilterDate, FilterSearch, FilterSelect } from "@/components/data/filter-bar";
import { BankingNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useBankAccounts } from "@/lib/hooks/lookups";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

const keys = ["bank_account_id", "status", "from", "to", "q"] as const;

export default function StatementLinesPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const { values, set, query } = useFilters(keys);
  const banks = useBankAccounts().data?.data ?? [];
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/bank-transactions", { params: { path, query: { ...query, limit: 500 } } });
  const rows = q.data?.data ?? [];
  const total = rows.reduce((s, r) => s + r.amount_cents, 0);
  const manage = can("reconciliation.manage");
  const [excluding, setExcluding] = useState<string | null>(null);

  async function act(fn: () => Promise<unknown>, msg: string) {
    try {
      await fn();
      toast.success(msg);
      qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    }
  }

  return (
    <>
      <PageHeader title="Banking" description="Every imported statement line, as the bank reported it." />
      <BankingNav />
      <FilterBar active={Object.keys(query).length > 0} onClear={() => set({ bank_account_id: "", status: "", from: "", to: "", q: "" })}>
        <FilterSelect label="Account" value={values.bank_account_id} onChange={(bank_account_id) => set({ bank_account_id })}
          options={[{ value: "", label: "All accounts" }, ...banks.map((b) => ({ value: b.id, label: b.name }))]} />
        <FilterSelect label="Status" value={values.status} onChange={(status) => set({ status })}
          options={[{ value: "", label: "Any status" }, { value: "unreconciled", label: "Unreconciled" }, { value: "reconciled", label: "Reconciled" }, { value: "excluded", label: "Excluded" }]} />
        <FilterDate label="From" value={values.from} onChange={(from) => set({ from })} />
        <FilterDate label="To" value={values.to} onChange={(to) => set({ to })} />
        <FilterSearch value={values.q} onChange={(v) => set({ q: v })} placeholder="Description or reference" />
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      {rows.length > 0 && (
        <p className="mb-3 text-sm text-muted-foreground">{rows.length} {rows.length === 1 ? "line" : "lines"}, net <span className="tabular font-semibold text-foreground">{money(total)}</span>{rows.length === 500 && ". Showing the first 500; narrow the filters to see the rest."}</p>
      )}
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-72" /></div> : rows.length === 0 ? <Empty title="No statement lines" body="Import a statement from the Accounts tab." /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Date</TH><TH>Description</TH><TH>Account</TH><TH>Status</TH><TH numeric>Amount</TH>{manage && <TH className="w-px"><span className="sr-only">Actions</span></TH>}</TR></THead>
            <TBody>
              {rows.map((t) => (
                <TR key={t.id}>
                  <TD className="whitespace-nowrap">{date(t.txn_date)}</TD>
                  <TD>
                    {t.description}
                    {t.reference && <span className="block text-xs text-muted-foreground">{t.reference}</span>}
                    {t.excluded_reason && <span className="block text-xs text-muted-foreground">Excluded: {t.excluded_reason}</span>}
                    {(t.matched_entry_ids ?? []).length > 0 && (
                      <span className="mt-0.5 flex flex-wrap gap-2 text-xs">
                        {(t.matched_entry_ids ?? []).map((id, i) => <Link key={id} className="text-muted-foreground underline hover:text-foreground" href={`/b/${businessID}/finance/transactions/${id}`}>{t.matched_references?.[i] || "journal"}</Link>)}
                      </span>
                    )}
                  </TD>
                  <TD className="text-muted-foreground">{t.bank_account_name}</TD>
                  <TD><StatusBadge status={t.status} /></TD>
                  <TD numeric className={cn("font-medium", t.amount_cents > 0 && "text-good")}>{money(t.amount_cents, { sign: true })}</TD>
                  {manage && (
                    <TD className="whitespace-nowrap text-right">
                      {t.status === "unreconciled" && <>
                        <Button size="sm" asChild><Link href={`/b/${businessID}/finance/banking/reconcile?bank_account_id=${t.bank_account_id}&line=${t.id}`}>Reconcile</Link></Button>
                        <Button size="sm" variant="ghost" aria-label="Exclude" title="Exclude (duplicate or not a real transaction)"
                          onClick={() => setExcluding(t.id)}><Ban /></Button>
                      </>}
                      {t.status === "excluded" && <Button size="sm" variant="ghost" onClick={() => act(() => fetchClient.POST("/api/v1/businesses/{businessID}/bank-transactions/{id}/include", { params: { path: { ...path, id: t.id } } }), "Included again")}><RotateCcw /> Include</Button>}
                      {t.status === "reconciled" && <Button size="sm" variant="ghost" onClick={() => act(() => fetchClient.POST("/api/v1/businesses/{businessID}/reconciliation/{id}/unmatch", { params: { path: { ...path, id: t.id } } }), "Unmatched")}><Unlink /> Unmatch</Button>}
                    </TD>
                  )}
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {excluding && <ExcludeDialog lineId={excluding} onClose={() => setExcluding(null)} />}
    </>
  );
}
