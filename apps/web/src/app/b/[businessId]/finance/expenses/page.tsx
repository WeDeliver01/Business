"use client";
import { Plus } from "lucide-react";
import Link from "next/link";
import { DocList } from "@/components/docs/doc-list";
import { ExpensesNav } from "@/components/docs/navs";
import { FilterBar, FilterDate, FilterSelect } from "@/components/data/filter-bar";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { $api } from "@/lib/api/client";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useSuppliers } from "@/lib/hooks/lookups";
import { useFilters } from "@/lib/hooks/search-params";

const keys = ["status", "supplier_id", "from", "to", "due_from", "due_to", "as_of"] as const;

export default function BillsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const { values, set, query } = useFilters(keys);
  const suppliers = useSuppliers().data?.data ?? [];
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/bills", { params: { path, query } });
  const rows = (q.data?.data ?? []).map((b) => ({
    id: b.id, number: b.number, contact: b.supplier_name, date: b.bill_date, due: b.due_date, status: b.match_status === "variance" && b.status === "draft" ? "variance" : b.status,
    total: b.total_cents, balance: b.balance_cents, overdueDays: b.days_overdue, reference: b.supplier_reference,
  }));
  return (
    <>
      <PageHeader title="Expenses" description="Supplier bills post to accounts payable; payments clear them. Bills from purchase orders are matched to what arrived."
        actions={can("purchases.manage") && <Button asChild><Link href={`/b/${businessID}/finance/expenses/new`}><Plus /> New bill</Link></Button>} />
      <ExpensesNav />
      <FilterBar active={Object.keys(query).length > 0} onClear={() => set(Object.fromEntries(keys.map((k) => [k, ""])))}>
        <FilterSelect label="Status" value={values.status} onChange={(status) => set({ status })} options={[
          { value: "", label: "All" }, { value: "draft", label: "Draft" }, { value: "open", label: "Outstanding" }, { value: "overdue", label: "Overdue" },
          { value: "paid", label: "Paid" }, { value: "void", label: "Void" }]} />
        <FilterSelect label="Supplier" value={values.supplier_id} onChange={(supplier_id) => set({ supplier_id })}
          options={[{ value: "", label: "All suppliers" }, ...suppliers.map((s) => ({ value: s.id, label: s.name }))]} />
        <FilterDate label="Billed from" value={values.from} onChange={(from) => set({ from })} />
        <FilterDate label="Billed to" value={values.to} onChange={(to) => set({ to })} />
        {(values.due_from || values.due_to) && <FilterDate label="Due by" value={values.due_to} onChange={(due_to) => set({ due_to })} />}
      </FilterBar>
      <DocList rows={rows} hrefBase={`/b/${businessID}/finance/expenses`} isPending={q.isPending} error={q.error} emptyTitle="No bills match" emptyBody="Change the filters, or capture a bill." />
    </>
  );
}
