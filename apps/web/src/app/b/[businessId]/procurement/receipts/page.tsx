"use client";
import { PackageCheck } from "lucide-react";
import Link from "next/link";
import { ProcurementNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";

export default function ReceiptsPage() {
  const { businessID, path } = useBiz();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/goods-receipts", { params: { path } });
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader title="Procurement" description="Every delivery counted in, so a supplier is only paid for what arrived." />
      <ProcurementNav />
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty icon={PackageCheck} title="No deliveries recorded" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Receipt</TH><TH>Order</TH><TH>Supplier</TH><TH>Received</TH><TH>By</TH><TH numeric>Rejected</TH></TR></THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id}>
                  <TD className="font-medium">{r.number}{r.notes && <span className="block text-xs font-normal text-muted-foreground">{r.notes}</span>}</TD>
                  <TD><Link className="hover:underline" href={`/b/${businessID}/procurement/orders/${r.purchase_order_id}`}>{r.purchase_order_number}</Link></TD>
                  <TD>{r.supplier_name}</TD>
                  <TD className="whitespace-nowrap">{date(r.received_date)}</TD>
                  <TD className="text-muted-foreground">{r.received_by_name}</TD>
                  <TD numeric className={Number(r.quantity_rejected) > 0 ? "font-semibold text-critical" : "text-muted-foreground"}>{Number(r.quantity_rejected)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
