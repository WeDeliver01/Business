"use client";
import { CalendarPlus, LogOut, ShieldOff, Unlock } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { roleLabel, TrialDialog } from "@/components/admin/dialogs";
import { MembershipBadge } from "@/components/admin/shell";
import { InvoiceStatus } from "@/components/billing/billing-view";
import { FormDialog } from "@/components/forms/form-dialog";
import { BackLink, DetailList } from "@/components/biz/detail";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { useMe } from "@/lib/hooks/business";

type Action = "sign-out" | "unlock" | "reset-mfa";

const copy: Record<Action, { title: string; body: string; label: string; done: string }> = {
  "sign-out": { title: "Sign out everywhere", label: "Sign out", done: "Signed out on every device",
    body: "Every session on every device ends now. Use it for a lost phone or a shared password; they sign in again with their password." },
  unlock: { title: "Unlock sign-in", label: "Unlock", done: "Sign-in unlocked",
    body: "Clears the 15-minute lock after too many wrong passwords, so they can try again now." },
  "reset-mfa": { title: "Reset two-step sign-in", label: "Reset two-step", done: "Two-step sign-in reset",
    body: "Only after you have confirmed who is asking, for example on a call to a number you already have. Their authenticator stops working, they are signed out everywhere, and they sign in with just their password until they set it up again." },
};

export default function AdminUserPage() {
  const { id } = useParams<{ id: string }>();
  const me = useMe().data;
  const { data: u, error } = $api.useQuery("get", "/api/v1/admin/users/{userID}", { params: { path: { userID: id } } });
  const [action, setAction] = useState<Action | null>(null);
  const [trial, setTrial] = useState(false);
  if (error) return <><BackLink href="/admin/users">People</BackLink><ErrorNote error={error} /></>;
  if (!u) return <div className="grid gap-4"><Skeleton className="h-9 w-64" /><Skeleton className="h-64" /></div>;
  const self = me?.id === u.id;
  const businesses = u.business_list ?? [], events = u.events ?? [], invoices = u.invoices ?? [], payments = u.payments ?? [];
  return (
    <>
      <BackLink href="/admin/users">People</BackLink>
      <PageHeader title={u.full_name} description={u.email}
        actions={self ? <p className="text-sm text-muted-foreground">This is you. Use your own security settings.</p> : <>
          {u.membership !== "lifetime" && <Button variant="secondary" onClick={() => setTrial(true)}><CalendarPlus /> More trial time</Button>}
          {u.locked_until && <Button variant="secondary" onClick={() => setAction("unlock")}><Unlock /> Unlock</Button>}
          <Button variant="secondary" onClick={() => setAction("sign-out")}><LogOut /> Sign out everywhere</Button>
          {u.mfa_enabled && <Button variant="secondary" onClick={() => setAction("reset-mfa")}><ShieldOff /> Reset two-step</Button>}
        </>} />
      <div className="grid gap-6 xl:grid-cols-[2fr_3fr]">
        <div className="grid content-start gap-6">
          <Card>
            <CardHeader><div><CardTitle>Membership</CardTitle><CardDescription>{u.owns ? `Covers the ${u.owns === 1 ? "business" : `${u.owns} businesses`} they own.` : "They own no business, so nothing depends on it."}</CardDescription></div><MembershipBadge status={u.membership} /></CardHeader>
            <CardContent>
              <DetailList items={[
                ["Trial ends", date(u.trial_ends_at)],
                ["Paid through", date(u.paid_through)],
                ["Lifetime since", date(u.lifetime_since)],
                [u.membership === "lapsed" ? "Access ended" : "Full access until", u.membership === "lifetime" ? "For life" : date(u.access_until)],
                ["Invoice waiting", u.open_invoice ? <Link key="i" href="/admin/billing" className="font-mono font-semibold hover:underline">{u.open_invoice}</Link> : "None"],
              ]} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Account</CardTitle>{u.platform_admin && <Badge tone="dark">platform admin</Badge>}</CardHeader>
            <CardContent>
              <DetailList items={[
                ["Two-step sign-in", u.mfa_enabled ? "On" : "Off"],
                ["Sign-in", u.locked_until ? <span key="l" className="font-semibold text-critical">Locked until {new Date(u.locked_until).toLocaleTimeString("en-ZA", { hour: "2-digit", minute: "2-digit" })}</span> : "Not locked"],
                ["Signed in on", `${u.sessions} ${u.sessions === 1 ? "device" : "devices"}`],
                ["Last sign-in", date(u.last_login_at)],
                ["Joined", date(u.created_at)],
              ]} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader><div><CardTitle>Security events</CardTitle><CardDescription>The latest 25 sign-ins, failures and changes.</CardDescription></div></CardHeader>
            {events.length === 0 ? <Empty title="No events" /> : (
              <ul className="divide-y px-6 pb-4 pt-2 text-sm">
                {events.map((e, i) => (
                  <li key={i} className="flex flex-wrap items-baseline justify-between gap-2 py-2">
                    <span><span className="font-medium">{e.kind.replace(/[._]/g, " ")}</span> {e.ip && <span className="text-muted-foreground">from {e.ip}</span>}</span>
                    <span className="text-xs text-muted-foreground">{new Date(e.created_at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" })}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
        <div className="grid content-start gap-6">
          <Card>
            <CardHeader><CardTitle>Businesses</CardTitle></CardHeader>
            {businesses.length === 0 ? <Empty title="Not in any business" body="They registered but have not created or joined a business." /> : (
              <Table>
                <THead><TR><TH>Business</TH><TH>Role</TH><TH>Access</TH></TR></THead>
                <TBody>{businesses.map((m) => (
                  <TR key={m.business_id}>
                    <TD><Link href={`/admin/businesses/${m.business_id}`} className="font-medium hover:underline">{m.name}</Link></TD>
                    <TD>{roleLabel(m.role)}</TD>
                    <TD><StatusBadge status={m.status} /></TD>
                  </TR>
                ))}</TBody>
              </Table>
            )}
          </Card>
          <Card>
            <CardHeader><div><CardTitle>Invoices</CardTitle><CardDescription>Record payments on the <Link href="/admin/billing" className="font-semibold text-foreground hover:underline">payments desk</Link>.</CardDescription></div></CardHeader>
            {invoices.length === 0 ? <Empty title="No invoices" body="An invoice is issued when they press pay for membership." /> : (
              <Table>
                <THead><TR><TH>Reference</TH><TH>Issued</TH><TH>For</TH><TH>Status</TH><TH numeric>Amount</TH></TR></THead>
                <TBody>{invoices.map((i) => (
                  <TR key={i.id}>
                    <TD className="font-mono text-xs font-semibold">{i.reference}</TD>
                    <TD>{date(i.issued_at)}</TD>
                    <TD>{i.kind === "lifetime" ? "Lifetime" : i.period_start ? `${date(i.period_start)} to ${date(i.period_end)}` : "One month"}</TD>
                    <TD><InvoiceStatus status={i.status} /></TD>
                    <TD numeric>{money(i.total_cents)}</TD>
                  </TR>
                ))}</TBody>
              </Table>
            )}
          </Card>
          <Card>
            <CardHeader><CardTitle>Payments</CardTitle></CardHeader>
            {payments.length === 0 ? <Empty title="No payments yet" /> : (
              <Table>
                <THead><TR><TH>Received</TH><TH>Invoice</TH><TH>Bank reference</TH><TH numeric>Amount</TH></TR></THead>
                <TBody>{payments.map((p) => (
                  <TR key={p.id}>
                    <TD>{date(p.received_on)}</TD>
                    <TD className="font-mono text-xs">{p.invoice_number}</TD>
                    <TD className="text-muted-foreground">{p.bank_reference}</TD>
                    <TD numeric>{money(p.amount_cents)}</TD>
                  </TR>
                ))}</TBody>
              </Table>
            )}
          </Card>
        </div>
      </div>
      {trial && <TrialDialog u={u} onClose={() => setTrial(false)} />}
      {action && (
        <FormDialog title={copy[action].title} submitLabel={copy[action].label} success={copy[action].done} onClose={() => setAction(null)}
          onSubmit={() => fetchClient.POST(`/api/v1/admin/users/{userID}/${action}`, { params: { path: { userID: u.id } } })}>
          <p className="text-sm text-muted-foreground">{copy[action].body}</p>
        </FormDialog>
      )}
    </>
  );
}
