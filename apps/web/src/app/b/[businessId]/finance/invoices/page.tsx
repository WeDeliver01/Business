"use client";
import { Plus } from "lucide-react";
import Link from "next/link";
import { DocList } from "@/components/docs/doc-list";
import { SalesNav } from "@/components/docs/navs";
import { FilterBar, FilterDate, FilterSelect } from "@/components/data/filter-bar";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { $api } from "@/lib/api/client";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useCustomers } from "@/lib/hooks/lookups";
import { useFilters } from "@/lib/hooks/search-params";

const keys = ["status", "customer_id", "from", "to", "product_id", "as_of"] as const;

export default function InvoicesPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const { values, set, query } = useFilters(keys);
  const customers = useCustomers().data?.data ?? [];
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/invoices", { params: { path, query } });
  const rows = (q.data?.data ?? []).map((i) => ({
    id: i.id, number: i.number, contact: i.customer_name, date: i.issue_date, due: i.due_date, status: i.status,
    total: i.total_cents, balance: i.balance_cents, overdueDays: i.days_overdue, reference: i.reference,
  }));
  return (
    <>
      <PageHeader title="Invoices" description="Sales invoices post to the ledger when issued; receipts clear them."
        actions={can("sales.manage") && <Button asChild><Link href={`/b/${businessID}/finance/invoices/new`}><Plus /> New invoice</Link></Button>} />
      <SalesNav />
      <FilterBar active={Object.keys(query).length > 0} onClear={() => set(Object.fromEntries(keys.map((k) => [k, ""])))}>
        <FilterSelect label="Status" value={values.status} onChange={(status) => set({ status })} options={[
          { value: "", label: "All" }, { value: "draft", label: "Draft" }, { value: "open", label: "Outstanding" }, { value: "overdue", label: "Overdue" },
          { value: "paid", label: "Paid" }, { value: "void", label: "Void" }]} />
        <FilterSelect label="Customer" value={values.customer_id} onChange={(customer_id) => set({ customer_id })}
          options={[{ value: "", label: "All customers" }, ...customers.map((c) => ({ value: c.id, label: c.name }))]} />
        <FilterDate label="Issued from" value={values.from} onChange={(from) => set({ from })} />
        <FilterDate label="Issued to" value={values.to} onChange={(to) => set({ to })} />
      </FilterBar>
      <DocList rows={rows} hrefBase={`/b/${businessID}/finance/invoices`} isPending={q.isPending} error={q.error}
        emptyTitle="No invoices match" emptyBody="Change the filters, or raise an invoice." />
    </>
  );
}
