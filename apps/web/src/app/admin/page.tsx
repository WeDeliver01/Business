"use client";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { AccessBadge, Attention, MembershipBadge } from "@/components/admin/shell";
import { CountTile } from "@/components/biz/detail";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date, money } from "@/lib/format";

export default function AdminOverviewPage() {
  const { data: o } = $api.useQuery("get", "/api/v1/admin/overview", {});
  if (!o) return <div className="grid gap-4"><Skeleton className="h-9 w-64" /><Skeleton className="h-28" /><Skeleton className="h-72" /></div>;
  const c = o.counts;
  const awaiting = o.awaiting_payment ?? [], attention = o.attention ?? [], recentBiz = o.recent_businesses ?? [], recentPay = o.recent_payments ?? [];
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Overview" description="Memberships, payments waiting to be matched, and the businesses that need someone to act." />
      {!o.bank_configured && (
        <div role="alert" className="mb-6 flex gap-3 rounded-lg border border-warning-wash bg-warning-wash/50 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <p><span className="font-semibold">No bank account for EFT payments.</span> Members are told the bank details are not set up yet. Set the BILLING_BANK_ values in the server&apos;s .env and redeploy.</p>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <CountTile label="Monthly renewals" value={money(o.monthly_revenue_cents, { whole: true })} hint={`${c.monthly} paying ${money(o.monthly_price_cents, { whole: true })} a month`} href="/admin/users?status=active" />
        <CountTile label="Collected this month" value={money(o.collected_this_month_cents, { whole: true })} hint={`${money(o.collected_last_month_cents, { whole: true })} last month`} href="/admin/billing?status=paid" />
        <CountTile label="Awaiting payment" value={o.open_invoices} tone={o.open_invoices ? "attention" : "neutral"} hint={`${money(o.open_invoices_cents, { whole: true })} invoiced`} href="/admin/billing" />
        <CountTile label="Owners on trial" value={c.trialing} hint={`${c.lifetime} lifetime, ${c.lapsed} lapsed`} href="/admin/users?status=trialing" />
        <CountTile label="Businesses" value={c.businesses} tone={c.read_only ? "attention" : "neutral"} hint={`${c.read_only} read-only, ${c.new_businesses_30d} new in 30 days`} href="/admin/businesses" />
      </div>

      <div className="mt-6 grid items-start gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Awaiting payment</CardTitle><Link href="/admin/billing" className="text-sm font-semibold hover:underline">Payments desk</Link></CardHeader>
          {awaiting.length === 0 ? <Empty title="No invoices waiting" body="When a member asks to pay, their invoice waits here until the EFT shows on the bank statement." /> : (
            <Table>
              <THead><TR><TH>Reference</TH><TH>Member</TH><TH>Issued</TH><TH>For</TH><TH numeric>Amount</TH></TR></THead>
              <TBody>{awaiting.map((i) => (
                <TR key={i.id}>
                  <TD className="font-mono text-xs font-semibold">{i.reference}</TD>
                  <TD><Link href={`/admin/users/${i.user_id}`} className="font-medium hover:underline">{i.member_name}</Link></TD>
                  <TD className="whitespace-nowrap">{date(i.issued_at)}</TD>
                  <TD>{i.kind === "lifetime" ? "Lifetime" : "One month"}</TD>
                  <TD numeric>{money(i.total_cents)}</TD>
                </TR>
              ))}</TBody>
            </Table>
          )}
        </Card>
        <Card>
          <CardHeader><CardTitle>Needs attention</CardTitle><Link href="/admin/businesses?status=attention" className="text-sm font-semibold hover:underline">All</Link></CardHeader>
          {attention.length === 0 ? <Empty title="Nothing to chase" body="No business is read-only, and no trial or paid month ends in the next 7 days." /> : (
            <Table>
              <THead><TR><TH>Business</TH><TH>Why</TH><TH>Owner</TH></TR></THead>
              <TBody>{attention.slice(0, 10).map((b) => (
                <TR key={b.id}>
                  <TD><Link href={`/admin/businesses/${b.id}`} className="font-medium hover:underline">{b.name}</Link></TD>
                  <TD><Attention text={b.attention} />{b.access_until && <p className="text-xs text-muted-foreground">{b.access === "full" ? "Until" : "Since"} {date(b.access_until)}</p>}</TD>
                  <TD>{b.owner_id ? <Link href={`/admin/users/${b.owner_id}`} className="hover:underline">{b.owner_name}</Link> : null}<p className="text-xs text-muted-foreground">{b.owner_email}</p></TD>
                </TR>
              ))}</TBody>
            </Table>
          )}
        </Card>
      </div>

      <div className="mt-6 grid items-start gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>New businesses</CardTitle><Link href="/admin/businesses" className="text-sm font-semibold hover:underline">All</Link></CardHeader>
          <Table>
            <THead><TR><TH>Business</TH><TH>Owner</TH><TH>Membership</TH><TH>Joined</TH></TR></THead>
            <TBody>{recentBiz.map((b) => (
              <TR key={b.id}>
                <TD><Link href={`/admin/businesses/${b.id}`} className="font-medium hover:underline">{b.name}</Link></TD>
                <TD className="text-muted-foreground">{b.owner_name}</TD>
                <TD>{b.access === "full" ? <MembershipBadge status={b.membership} /> : <AccessBadge access={b.access} />}</TD>
                <TD>{date(b.created_at)}</TD>
              </TR>
            ))}</TBody>
          </Table>
        </Card>
        <Card>
          <CardHeader><CardTitle>Latest payments</CardTitle><Link href="/admin/billing?status=paid" className="text-sm font-semibold hover:underline">All</Link></CardHeader>
          {recentPay.length === 0 ? <Empty title="No payments recorded yet" body="Record an EFT on the payments desk when it shows on the bank statement." /> : (
            <Table>
              <THead><TR><TH>Received</TH><TH>Member</TH><TH>Invoice</TH><TH numeric>Amount</TH></TR></THead>
              <TBody>{recentPay.map((p) => (
                <TR key={p.id}>
                  <TD>{date(p.received_on)}</TD>
                  <TD><Link href={`/admin/users/${p.user_id}`} className="font-medium hover:underline">{p.member_name}</Link></TD>
                  <TD><span className="font-mono text-xs">{p.invoice_number}</span><p className="text-xs text-muted-foreground">{p.kind === "lifetime" ? "Lifetime" : "One month"}</p></TD>
                  <TD numeric>{money(p.amount_cents)}</TD>
                </TR>
              ))}</TBody>
            </Table>
          )}
        </Card>
      </div>
    </>
  );
}
