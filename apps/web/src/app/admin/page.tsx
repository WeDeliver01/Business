"use client";
import { AlertTriangle } from "lucide-react";
import Link from "next/link";
import { Attention, planLabel, SubStatus } from "@/components/admin/shell";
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
  const attention = o.attention ?? [], plans = o.plans ?? [], recentBiz = o.recent_businesses ?? [], recentPay = o.recent_payments ?? [];
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Overview" description="Subscriptions, payments and the accounts that need someone to act." />
      {!o.eft_configured && (
        <div role="alert" className="mb-6 flex gap-3 rounded-lg border border-warning-wash bg-warning-wash/50 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
          <p><span className="font-semibold">No bank account for EFT payments.</span> Businesses see no account to pay into. Set the EFT_ values in the server&apos;s .env and redeploy.</p>
        </div>
      )}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <CountTile label="Monthly recurring revenue" value={money(o.mrr_cents, { whole: true })} hint={`${c.active} paying ${c.active === 1 ? "business" : "businesses"}`} />
        <CountTile label="Collected this month" value={money(o.collected_this_month_cents, { whole: true })} hint={`${money(o.collected_last_month_cents, { whole: true })} last month`} href="/admin/payments" />
        <CountTile label="On trial" value={c.trialing} hint={`${c.new_businesses_30d} new in 30 days`} href="/admin/businesses?status=trialing" />
        <CountTile label="Need attention" value={attention.length} tone={attention.length ? "attention" : "neutral"} hint={`${c.past_due} overdue, ${c.suspended} suspended`} href="/admin/businesses?status=attention" />
        <CountTile label="People" value={c.users} hint={`${c.new_users_30d} new in 30 days`} href="/admin/users" />
      </div>

      <div className="mt-6 grid items-start gap-6 xl:grid-cols-[3fr_2fr]">
        <Card>
          <CardHeader><CardTitle>Needs attention</CardTitle><Link href="/admin/businesses?status=attention" className="text-sm font-semibold hover:underline">All</Link></CardHeader>
          {attention.length === 0 ? <Empty title="Nothing to chase" body="No trials ending, renewals due, overdue accounts or suspensions." /> : (
            <Table>
              <THead><TR><TH>Business</TH><TH>Why</TH><TH>Plan</TH><TH>Reference</TH><TH numeric>Monthly</TH></TR></THead>
              <TBody>{attention.slice(0, 10).map((b) => (
                <TR key={b.id}>
                  <TD><Link href={`/admin/businesses/${b.id}`} className="font-medium hover:underline">{b.name}</Link><p className="text-xs text-muted-foreground">{b.owner_email}</p></TD>
                  <TD><Attention text={b.attention} /><p className="text-xs text-muted-foreground">{b.status === "trialing" ? `Trial ${date(b.trial_ends_at)}` : b.current_period_end ? `Paid to ${date(b.current_period_end)}` : ""}</p></TD>
                  <TD>{planLabel[b.plan]}</TD>
                  <TD className="font-mono text-xs">{b.payment_reference}</TD>
                  <TD numeric>{money(b.monthly_fee_cents)}</TD>
                </TR>
              ))}</TBody>
            </Table>
          )}
        </Card>
        <Card>
          <CardHeader><CardTitle>Plans</CardTitle></CardHeader>
          <Table>
            <THead><TR><TH>Plan</TH><TH numeric>Price</TH><TH numeric>Paying</TH><TH numeric>Trial</TH><TH numeric>Monthly</TH></TR></THead>
            <TBody>
              {plans.map((p) => (
                <TR key={p.plan}><TD>{planLabel[p.plan]}</TD><TD numeric>{money(p.monthly_fee_cents, { whole: true })}</TD><TD numeric>{p.active}</TD><TD numeric>{p.trialing}</TD><TD numeric>{money(p.active * p.monthly_fee_cents, { whole: true })}</TD></TR>
              ))}
              <TR className="font-semibold"><TD>Total</TD><TD /><TD numeric>{c.active}</TD><TD numeric>{c.trialing}</TD><TD numeric>{money(o.mrr_cents, { whole: true })}</TD></TR>
            </TBody>
          </Table>
        </Card>
      </div>

      <div className="mt-6 grid items-start gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>New businesses</CardTitle><Link href="/admin/businesses" className="text-sm font-semibold hover:underline">All</Link></CardHeader>
          <Table>
            <THead><TR><TH>Business</TH><TH>Owner</TH><TH>Status</TH><TH>Joined</TH></TR></THead>
            <TBody>{recentBiz.map((b) => (
              <TR key={b.id}>
                <TD><Link href={`/admin/businesses/${b.id}`} className="font-medium hover:underline">{b.name}</Link></TD>
                <TD className="text-muted-foreground">{b.owner_name}</TD>
                <TD><SubStatus status={b.status} suspended={!!b.suspended_at} /></TD>
                <TD>{date(b.created_at)}</TD>
              </TR>
            ))}</TBody>
          </Table>
        </Card>
        <Card>
          <CardHeader><CardTitle>Latest payments</CardTitle><Link href="/admin/payments" className="text-sm font-semibold hover:underline">All</Link></CardHeader>
          {recentPay.length === 0 ? <Empty title="No payments recorded yet" body="Record an EFT from a business's page when it shows on the bank statement." /> : (
            <Table>
              <THead><TR><TH>Paid</TH><TH>Business</TH><TH>Covers</TH><TH numeric>Amount</TH></TR></THead>
              <TBody>{recentPay.map((p) => (
                <TR key={p.id}>
                  <TD>{date(p.paid_on)}</TD>
                  <TD><Link href={`/admin/businesses/${p.business_id}`} className="font-medium hover:underline">{p.business_name}</Link></TD>
                  <TD className="text-muted-foreground">{date(p.period_start)} to {date(p.period_end)}</TD>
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
