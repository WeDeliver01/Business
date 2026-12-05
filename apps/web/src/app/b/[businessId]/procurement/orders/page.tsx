"use client";
import { PackageSearch, Plus } from "lucide-react";
import Link from "next/link";
import { FilterBar, FilterSelect } from "@/components/data/filter-bar";
import { ProcurementNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date, money, count } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useSuppliers } from "@/lib/hooks/lookups";
import { useFilters } from "@/lib/hooks/search-params";

const statuses = ["draft", "pending_approval", "approved", "partially_received", "received", "closed", "cancelled"];

export default function OrdersPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const { values, set, query } = useFilters(["status", "supplier_id"] as const);
  const suppliers = useSuppliers().data?.data ?? [];
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/purchase-orders", { params: { path, query } });
  const rows = q.data?.data ?? [];
  const total = rows.reduce((s, o) => s + o.total_cents, 0);
  return (
    <>
      <PageHeader title="Procurement" description="Orders above the approval threshold need a second person to approve before they go to the supplier."
        actions={can("procurement.manage") && <Button asChild><Link href={`/b/${businessID}/procurement/orders/new`}><Plus /> New order</Link></Button>} />
      <ProcurementNav />
      <FilterBar active={Object.keys(query).length > 0} onClear={() => set({ status: "", supplier_id: "" })}>
        <FilterSelect label="Status" value={values.status} onChange={(status) => set({ status })} options={[{ value: "", label: "Any status" }, ...statuses.map((s) => ({ value: s, label: s.replace(/_/g, " ") }))]} />
        <FilterSelect label="Supplier" value={values.supplier_id} onChange={(supplier_id) => set({ supplier_id })} options={[{ value: "", label: "All suppliers" }, ...suppliers.map((s) => ({ value: s.id, label: s.name }))]} />
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      {rows.length > 0 && <p className="mb-3 text-sm text-muted-foreground">{count(rows.length, "order")}, <span className="tabular font-semibold text-foreground">{money(total)}</span> including VAT</p>}
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-60" /></div> : rows.length === 0 ? <Empty icon={PackageSearch} title="No purchase orders" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Order</TH><TH>Supplier</TH><TH>Ordered</TH><TH>Expected</TH><TH>Status</TH><TH numeric>Total</TH></TR></THead>
            <TBody>
              {rows.map((o) => (
                <TR key={o.id} className="relative">
                  <TD><Link href={`/b/${businessID}/procurement/orders/${o.id}`} className="font-medium after:absolute after:inset-0 hover:underline">{o.number}</Link><span className="block text-xs text-muted-foreground">by {o.created_by_name}</span></TD>
                  <TD>{o.supplier_name}</TD>
                  <TD className="whitespace-nowrap">{date(o.order_date)}</TD>
                  <TD className="whitespace-nowrap">{o.expected_date ? date(o.expected_date) : "-"}</TD>
                  <TD><StatusBadge status={o.status} /></TD>
                  <TD numeric className="font-medium">{money(o.total_cents)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
