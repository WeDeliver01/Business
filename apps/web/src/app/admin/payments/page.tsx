"use client";
import Link from "next/link";
import { PageHeader } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date, money } from "@/lib/format";

export default function AdminPaymentsPage() {
  const { data, isPending, error } = $api.useQuery("get", "/api/v1/admin/payments", {});
  const rows = data?.data ?? [];
  const total = rows.reduce((s, p) => s + p.amount_cents, 0);
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Payments" description="Subscription payments recorded in the console, newest first. Record a new one from the business's page." />
      <ErrorNote error={error} />
      <Card>
        {isPending ? <Skeleton className="m-6 h-64" /> : rows.length === 0 ? <Empty title="No payments recorded yet" body="When an EFT shows on the bank statement, find the business by its reference and record it there." /> : (
          <Table>
            <THead><TR><TH>Paid</TH><TH>Business</TH><TH>Reference</TH><TH>Covers</TH><TH>Method</TH><TH>Recorded by</TH><TH numeric>Amount</TH></TR></THead>
            <TBody>
              {rows.map((p) => (
                <TR key={p.id}>
                  <TD>{date(p.paid_on)}</TD>
                  <TD><Link href={`/admin/businesses/${p.business_id}`} className="font-medium hover:underline">{p.business_name}</Link><p className="font-mono text-xs text-muted-foreground">{p.payment_reference}</p></TD>
                  <TD className="font-mono text-xs">{p.reference}</TD>
                  <TD>{date(p.period_start)} to {date(p.period_end)}</TD>
                  <TD className="uppercase">{p.method}</TD>
                  <TD>{p.recorded_by}</TD>
                  <TD numeric>{money(p.amount_cents)}</TD>
                </TR>
              ))}
              <TR className="font-semibold"><TD colSpan={6}>Total of {rows.length} {rows.length === 1 ? "payment" : "payments"}</TD><TD numeric>{money(total)}</TD></TR>
            </TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
