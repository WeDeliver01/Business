"use client";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { ContactDialog } from "@/components/docs/contact-dialog";
import { SalesNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { money } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useCustomers } from "@/lib/hooks/lookups";
import { cn } from "@/lib/utils";

export default function CustomersPage() {
  const { businessID } = useBiz();
  const can = useCan();
  const [adding, setAdding] = useState(false);
  const q = useCustomers();
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader title="Invoices" description="Customers, their terms and what they owe."
        actions={can("sales.manage") && <Button onClick={() => setAdding(true)}><Plus /> New customer</Button>} />
      <SalesNav />
      <ErrorNote error={q.error} />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty title="No customers yet" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Customer</TH><TH>Email</TH><TH numeric>Terms</TH><TH numeric>Outstanding</TH><TH numeric>Overdue</TH></TR></THead>
            <TBody>
              {rows.map((c) => (
                <TR key={c.id}>
                  <TD className="font-medium"><Link className="hover:underline" href={`/b/${businessID}/finance/invoices/customers/${c.id}`}>{c.name}</Link>{!c.is_active && <span className="ml-2 text-xs text-muted-foreground">archived</span>}</TD>
                  <TD className="text-muted-foreground">{c.email ?? "-"}</TD>
                  <TD numeric>{c.payment_terms_days} days</TD>
                  <TD numeric><Link className="hover:underline" href={`/b/${businessID}/finance/invoices?customer_id=${c.id}&status=open`}>{money(c.outstanding_cents)}</Link></TD>
                  <TD numeric className={cn((c.overdue_cents ?? 0) > 0 && "font-semibold text-critical")}>
                    <Link className="hover:underline" href={`/b/${businessID}/finance/invoices?customer_id=${c.id}&status=overdue`}>{money(c.overdue_cents)}</Link>
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      <ContactDialog open={adding} onOpenChange={setAdding} kind="customer" />
    </>
  );
}
