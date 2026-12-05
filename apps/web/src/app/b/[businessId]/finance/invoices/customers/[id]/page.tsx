"use client";
import { ArrowRight, Plus } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { BackLink, CountTile, DetailList } from "@/components/biz/detail";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

/**
 * The Finance view of a customer: what was invoiced, what was paid and what is owed. The same
 * customer record carries the relationship, work and pipeline in the Business workspace.
 */
export default function FinanceCustomerPage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const can = useCan();
  const b = `/b/${businessID}`;
  const p = { ...path, id };
  const cust = $api.useQuery("get", "/api/v1/businesses/{businessID}/customers/{id}", { params: { path: p } });
  const rel = $api.useQuery("get", "/api/v1/businesses/{businessID}/customers/{id}/relationship", { params: { path: p } }, { enabled: can("crm.view") || can("sales.view") });
  const invoices = $api.useQuery("get", "/api/v1/businesses/{businessID}/invoices", { params: { path, query: { customer_id: id } } });
  const payments = $api.useQuery("get", "/api/v1/businesses/{businessID}/payments", { params: { path, query: { direction: "received", customer_id: id } } });
  const c = cust.data;
  const k = rel.data?.commercial;
  const inv = invoices.data?.data ?? [];
  const pays = payments.data?.data ?? [];
  const open = inv.filter((i) => i.status === "issued" || i.status === "partially_paid");
  const aged = [
    { label: "Not yet due", test: (d: number) => d <= 0 },
    { label: "1 to 30 days", test: (d: number) => d > 0 && d <= 30 },
    { label: "31 to 60 days", test: (d: number) => d > 30 && d <= 60 },
    { label: "61 to 90 days", test: (d: number) => d > 60 && d <= 90 },
    { label: "Over 90 days", test: (d: number) => d > 90 },
  ].map((bucket) => ({ ...bucket, cents: open.filter((i) => bucket.test(i.days_overdue)).reduce((s, i) => s + i.balance_cents, 0) }));

  return (
    <>
      <BackLink href={`${b}/finance/invoices/customers`}>Customers</BackLink>
      <ErrorNote error={cust.error} className="mb-4" />
      {cust.isPending ? <Skeleton className="h-64" /> : c && (
        <>
          <PageHeader eyebrow="Customer account" title={c.name}
            description={<>Terms {c.payment_terms_days} days{c.credit_limit_cents != null && <> · credit limit {money(c.credit_limit_cents, { whole: true })}</>}{!c.is_active && <Badge className="ml-2">archived</Badge>}</>}
            actions={
              <>
                {can("crm.view") && <Button asChild variant="secondary"><Link href={`${b}/crm/customers/${id}`}>Relationship view <ArrowRight /></Link></Button>}
                {can("sales.manage") && <Button asChild><Link href={`${b}/finance/invoices/new?customer_id=${id}`}><Plus /> Invoice</Link></Button>}
              </>
            } />
          <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <CountTile label="Outstanding" value={money(c.outstanding_cents ?? 0)} href={`${b}/finance/invoices?customer_id=${id}&status=open`} />
            <CountTile label="Overdue" value={money(c.overdue_cents ?? 0)} href={`${b}/finance/invoices?customer_id=${id}&status=overdue`} tone={(c.overdue_cents ?? 0) > 0 ? "critical" : "neutral"} />
            <CountTile label="Invoiced, last 12 months" value={money(k?.invoiced_12m_cents ?? 0)} />
            <CountTile label="Received, last 12 months" value={money(k?.received_12m_cents ?? 0)} />
          </div>
          <div className="grid gap-6 xl:grid-cols-3">
            <div className="grid content-start gap-6 xl:col-span-2">
              <Card>
                <CardHeader><div><CardTitle>Invoices</CardTitle><CardDescription>Newest first</CardDescription></div></CardHeader>
                {invoices.isPending ? <div className="p-6"><Skeleton className="h-32" /></div> : inv.length === 0 ? <Empty title="No invoices yet" /> : (
                  <Table>
                    <THead><TR className="hover:bg-transparent"><TH>Number</TH><TH>Issued</TH><TH>Due</TH><TH>Status</TH><TH numeric>Total</TH><TH numeric>Balance</TH></TR></THead>
                    <TBody>
                      {inv.map((i) => (
                        <TR key={i.id}>
                          <TD><Link className="font-medium hover:underline" href={`${b}/finance/invoices/${i.id}`}>{i.number}</Link></TD>
                          <TD className="tabular">{date(i.issue_date)}</TD>
                          <TD className={cn("tabular", i.days_overdue > 0 && i.balance_cents > 0 && "font-semibold text-critical")}>{date(i.due_date)}</TD>
                          <TD><StatusBadge status={i.days_overdue > 0 && i.balance_cents > 0 ? "overdue" : i.status} /></TD>
                          <TD numeric>{money(i.total_cents)}</TD>
                          <TD numeric>{money(i.balance_cents)}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                )}
              </Card>
              <Card>
                <CardHeader><div><CardTitle>Payments received</CardTitle><CardDescription>Posted and reversed receipts from this customer</CardDescription></div></CardHeader>
                {payments.isPending ? <div className="p-6"><Skeleton className="h-24" /></div> : pays.length === 0 ? <Empty title="No payments recorded" /> : (
                  <Table>
                    <THead><TR className="hover:bg-transparent"><TH>Date</TH><TH>Method</TH><TH>Account</TH><TH>Reference</TH><TH>Status</TH><TH numeric>Amount</TH></TR></THead>
                    <TBody>
                      {pays.map((x) => (
                        <TR key={x.id}>
                          <TD className="tabular">{date(x.payment_date)}</TD>
                          <TD>{x.method.replace(/_/g, " ")}</TD>
                          <TD className="text-muted-foreground">{x.bank_account_name}</TD>
                          <TD className="text-muted-foreground">{x.reference ?? "-"}</TD>
                          <TD><StatusBadge status={x.status} /></TD>
                          <TD numeric><Link className="hover:underline" href={`${b}/finance/transactions/${x.journal_entry_id}`}>{money(x.amount_cents)}</Link></TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                )}
              </Card>
            </div>
            <div className="grid content-start gap-6">
              <Card>
                <CardHeader><div><CardTitle>Ageing</CardTitle><CardDescription>Open balance by days past due</CardDescription></div></CardHeader>
                <CardContent>
                  <ul className="grid gap-2 text-sm">
                    {aged.map((a) => (
                      <li key={a.label} className="flex justify-between"><span className="text-muted-foreground">{a.label}</span><span className={cn("tabular", a.cents > 0 && a.label !== "Not yet due" && "font-semibold text-critical")}>{money(a.cents)}</span></li>
                    ))}
                  </ul>
                </CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle>Billing details</CardTitle></CardHeader>
                <CardContent>
                  <DetailList cols={1} items={[
                    ["VAT number", c.vat_number],
                    ["Billing address", c.billing_address && <span className="whitespace-pre-line">{c.billing_address}</span>],
                    ["Accounts email", c.email],
                    ["Payment terms", `${c.payment_terms_days} days`],
                    ["Credit limit", c.credit_limit_cents != null ? money(c.credit_limit_cents) : "None set"],
                    ["First invoice", k?.first_invoice_date ? date(k.first_invoice_date) : "None"],
                    ["Lifetime invoiced", k ? money(k.invoiced_total_cents) : null],
                  ]} />
                </CardContent>
              </Card>
            </div>
          </div>
        </>
      )}
    </>
  );
}
