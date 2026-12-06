"use client";
import Link from "next/link";
import { FilterBar, FilterDate, FilterSearch, FilterSelect } from "@/components/data/filter-bar";
import { SubNav } from "@/components/docs/sub-nav";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";

const keys = ["source_type", "from", "to", "q"] as const;
const sources = ["manual", "opening_balance", "invoice", "invoice_void", "bill", "bill_void", "payment", "transaction", "bank", "reversal", "depreciation", "transfer", "balance_update", "store_sale", "store_refund"];

export default function JournalsPage() {
  const { businessID, path } = useBiz();
  const { values, set, query } = useFilters(keys);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/journal-entries", { params: { path, query: { ...query, limit: 200 } } });
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader title="Transactions" description="Journal entries in posting order. Posted entries never change; corrections are reversals." />
      <SubNav items={[{ href: "/finance/transactions", label: "Ledger lines", exact: true }, { href: "/finance/transactions/journals", label: "Journal entries" }]} />
      <FilterBar active={Object.keys(query).length > 0} onClear={() => set({ source_type: "", from: "", to: "", q: "" })}>
        <FilterSelect label="Source" value={values.source_type} onChange={(source_type) => set({ source_type })}
          options={[{ value: "", label: "All sources" }, ...sources.map((s) => ({ value: s, label: s.replace(/_/g, " ") }))]} />
        <FilterDate label="From" value={values.from} onChange={(from) => set({ from })} />
        <FilterDate label="To" value={values.to} onChange={(to) => set({ to })} />
        <FilterSearch value={values.q} onChange={(v) => set({ q: v })} placeholder="Description or reference" />
      </FilterBar>
      <ErrorNote error={q.error} />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-72" /></div> : rows.length === 0 ? <Empty title="No journal entries" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH numeric>No.</TH><TH>Date</TH><TH>Description</TH><TH>Source</TH><TH>Posted by</TH><TH numeric>Amount</TH></TR></THead>
            <TBody>
              {rows.map((e) => (
                <TR key={e.id} className="relative">
                  <TD numeric className="text-muted-foreground">{e.entry_number}</TD>
                  <TD className="whitespace-nowrap">{date(e.entry_date)}</TD>
                  <TD>
                    <Link href={`/b/${businessID}/finance/transactions/${e.id}`} className="after:absolute after:inset-0 hover:underline">{e.description}</Link>
                    {e.reversed_by_entry_id && <Badge className="ml-2">reversed</Badge>}
                    {e.reverses_entry_id && <Badge className="ml-2" tone="warning">reversal</Badge>}
                  </TD>
                  <TD className="capitalize text-muted-foreground">{e.source_type.replace(/_/g, " ")}</TD>
                  <TD className="text-muted-foreground">{e.posted_by_name ?? "-"}</TD>
                  <TD numeric className="font-medium">{money(e.total_cents)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
