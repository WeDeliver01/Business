"use client";
import { Ban, CreditCard, Pencil, RotateCcw, ShieldCheck, UserPlus } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { AddMemberDialog, MemberDialog, PaymentDialog, PlanDialog, ReactivateDialog, roleLabel, SuspendDialog } from "@/components/admin/dialogs";
import { actionLabel, Attention, planLabel, SubStatus } from "@/components/admin/shell";
import { BackLink, DetailList } from "@/components/biz/detail";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, type Schemas } from "@/lib/api/client";
import { date, money } from "@/lib/format";

type Dialog = "payment" | "plan" | "suspend" | "reactivate" | "add" | { member: Schemas["ConsoleMember"] } | null;

export default function AdminBusinessPage() {
  const { id } = useParams<{ id: string }>();
  const { data: b, error } = $api.useQuery("get", "/api/v1/admin/businesses/{businessID}", { params: { path: { businessID: id } } });
  const [dialog, setDialog] = useState<Dialog>(null);
  if (error) return <><BackLink href="/admin/businesses">Businesses</BackLink><ErrorNote error={error} /></>;
  if (!b) return <div className="grid gap-4"><Skeleton className="h-9 w-64" /><Skeleton className="h-64" /></div>;
  const members = b.member_list ?? [], invites = b.invitations ?? [], payments = b.payments ?? [], history = b.history ?? [];
  const close = () => setDialog(null);

  return (
    <>
      <BackLink href="/admin/businesses">Businesses</BackLink>
      <PageHeader title={b.name} description={<>{b.legal_name} · <span className="font-mono">/b/{b.slug}</span></>}
        actions={<>
          <Button onClick={() => setDialog("payment")}><CreditCard /> Record payment</Button>
          <Button variant="secondary" onClick={() => setDialog("plan")}><Pencil /> Plan and status</Button>
          {b.suspended_at
            ? <Button variant="secondary" onClick={() => setDialog("reactivate")}><RotateCcw /> Reactivate</Button>
            : <Button variant="secondary" onClick={() => setDialog("suspend")}><Ban /> Suspend</Button>}
        </>} />

      {b.suspended_at && (
        <div role="status" className="mb-6 rounded-lg border border-critical-wash bg-critical-wash/50 px-4 py-3 text-sm">
          <p className="font-semibold text-critical">Suspended since {date(b.suspended_at)}</p>
          <p className="text-on-error-container">{b.suspended_reason}</p>
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[2fr_3fr]">
        <div className="grid content-start gap-6">
          <Card>
            <CardHeader><CardTitle>Subscription</CardTitle><SubStatus status={b.status} suspended={!!b.suspended_at} /></CardHeader>
            <CardContent>
              <DetailList items={[
                ["Plan", `${planLabel[b.plan]}, ${money(b.monthly_fee_cents)} a month`],
                ["Payment reference", <span key="r" className="font-mono">{b.payment_reference}</span>],
                ...(b.status === "trialing" ? [["Trial ends", date(b.trial_ends_at)] as [string, React.ReactNode]] : []),
                ["Paid up to", b.current_period_end ? date(b.current_period_end) : null],
                ["Needs", b.attention ? <Attention key="a" text={b.attention} /> : "Nothing"],
                ["Last sign-in by anyone", date(b.last_active_at)],
              ]} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader><div><CardTitle>Business</CardTitle><CardDescription>Account details only. The console does not open the books, customers or documents.</CardDescription></div></CardHeader>
            <CardContent>
              <DetailList items={[
                ["Legal name", b.legal_name], ["Trading name", b.trading_name], ["Registration number", b.registration_number],
                ["VAT number", b.vat_number], ["Industry", b.industry], ["Email", b.email], ["Phone", b.phone], ["Joined", date(b.created_at)],
              ]} />
            </CardContent>
          </Card>
        </div>

        <div className="grid content-start gap-6">
          <Card>
            <CardHeader><CardTitle>People</CardTitle><Button size="sm" variant="secondary" onClick={() => setDialog("add")}><UserPlus /> Give access</Button></CardHeader>
            <Table>
              <THead><TR><TH>Person</TH><TH>Role</TH><TH>Access</TH><TH>Two-step</TH><TH>Last sign-in</TH><TH /></TR></THead>
              <TBody>
                {members.map((m) => (
                  <TR key={m.user_id}>
                    <TD><Link href={`/admin/users/${m.user_id}`} className="font-medium hover:underline">{m.full_name}</Link><p className="text-xs text-muted-foreground">{m.email}</p></TD>
                    <TD>{roleLabel(m.role)}</TD>
                    <TD><StatusBadge status={m.status} /></TD>
                    <TD>{m.mfa_enabled ? <Badge tone="good"><ShieldCheck className="size-3" aria-hidden /> on</Badge> : <span className="text-muted-foreground">off</span>}</TD>
                    <TD>{date(m.last_login_at)}</TD>
                    <TD numeric><Button size="sm" variant="ghost" onClick={() => setDialog({ member: m })}>Change</Button></TD>
                  </TR>
                ))}
                {invites.map((i) => (
                  <TR key={i.id}>
                    <TD><span className="font-medium">{i.email}</span><p className="text-xs text-muted-foreground">Invited {date(i.created_at)}, expires {date(i.expires_at)}</p></TD>
                    <TD>{roleLabel(i.role)}</TD><TD><StatusBadge status="invited" /></TD><TD /><TD /><TD />
                  </TR>
                ))}
              </TBody>
            </Table>
          </Card>

          <Card>
            <CardHeader><CardTitle>Payments</CardTitle></CardHeader>
            {payments.length === 0 ? <Empty title="No payments yet" body={`Look for ${b.payment_reference} on the bank statement, then record it here.`} /> : (
              <Table>
                <THead><TR><TH>Paid</TH><TH>Covers</TH><TH>Method</TH><TH>Reference</TH><TH>Recorded by</TH><TH numeric>Amount</TH></TR></THead>
                <TBody>{payments.map((p) => (
                  <TR key={p.id}>
                    <TD>{date(p.paid_on)}</TD>
                    <TD>{date(p.period_start)} to {date(p.period_end)}<p className="text-xs text-muted-foreground">{p.months} {p.months === 1 ? "month" : "months"}</p></TD>
                    <TD className="uppercase">{p.method}</TD>
                    <TD className="font-mono text-xs">{p.reference}</TD>
                    <TD>{p.recorded_by}</TD>
                    <TD numeric>{money(p.amount_cents)}</TD>
                  </TR>
                ))}</TBody>
              </Table>
            )}
          </Card>

          <Card>
            <CardHeader><div><CardTitle>Console history</CardTitle><CardDescription>Also written to the business&apos;s own audit log.</CardDescription></div></CardHeader>
            {history.length === 0 ? <Empty title="Nothing changed from the console yet" /> : (
              <ul className="divide-y px-6 pb-4 pt-2 text-sm">
                {history.map((h) => (
                  <li key={h.id} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                    <span><span className="font-medium">{actionLabel(h.action)}</span> <span className="text-muted-foreground">by {h.actor}</span></span>
                    <span className="text-xs text-muted-foreground">{date(h.created_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      {dialog === "payment" && <PaymentDialog b={b} onClose={close} />}
      {dialog === "plan" && <PlanDialog b={b} onClose={close} />}
      {dialog === "suspend" && <SuspendDialog b={b} onClose={close} />}
      {dialog === "reactivate" && <ReactivateDialog b={b} onClose={close} />}
      {dialog === "add" && <AddMemberDialog b={b} onClose={close} />}
      {dialog && typeof dialog === "object" && <MemberDialog b={b} m={dialog.member} onClose={close} />}
    </>
  );
}
