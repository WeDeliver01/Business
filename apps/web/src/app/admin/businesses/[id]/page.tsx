"use client";
import { ShieldCheck, UserPlus } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { AddMemberDialog, MemberDialog, roleLabel } from "@/components/admin/dialogs";
import { AccessBadge, actionLabel, Attention, MembershipBadge } from "@/components/admin/shell";
import { BackLink, DetailList } from "@/components/biz/detail";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, type Schemas } from "@/lib/api/client";
import { date } from "@/lib/format";

type Dialog = "add" | { member: Schemas["ConsoleMember"] } | null;

export default function AdminBusinessPage() {
  const { id } = useParams<{ id: string }>();
  const { data: b, error } = $api.useQuery("get", "/api/v1/admin/businesses/{businessID}", { params: { path: { businessID: id } } });
  const [dialog, setDialog] = useState<Dialog>(null);
  if (error) return <><BackLink href="/admin/businesses">Businesses</BackLink><ErrorNote error={error} /></>;
  if (!b) return <div className="grid gap-4"><Skeleton className="h-9 w-64" /><Skeleton className="h-64" /></div>;
  const members = b.member_list ?? [], invites = b.invitations ?? [], history = b.history ?? [];
  const close = () => setDialog(null);

  return (
    <>
      <BackLink href="/admin/businesses">Businesses</BackLink>
      <PageHeader title={b.name} description={<>{b.legal_name} · <span className="font-mono">/b/{b.slug}</span></>}
        actions={<Button variant="secondary" onClick={() => setDialog("add")}><UserPlus /> Give access</Button>} />

      {b.access === "read_only" && (
        <div role="status" className="mb-6 rounded-lg border border-critical-wash bg-critical-wash/50 px-4 py-3 text-sm">
          <p className="font-semibold text-critical">Read-only{b.access_until ? ` since ${date(b.access_until)}` : ""}</p>
          <p className="text-on-error-container">
            {b.owner_id ? "No owner of this business is a member. Its people can still read and export everything; changes wait until an owner pays." : "This business has no active owner. Give someone the owner role to restore it."}
          </p>
        </div>
      )}

      <div className="grid gap-6 xl:grid-cols-[2fr_3fr]">
        <div className="grid content-start gap-6">
          <Card>
            <CardHeader><div><CardTitle>Access</CardTitle><CardDescription>Follows the owner whose membership lasts longest.</CardDescription></div><AccessBadge access={b.access} /></CardHeader>
            <CardContent>
              <DetailList items={[
                ["Owner", b.owner_id ? <Link key="o" href={`/admin/users/${b.owner_id}`} className="font-medium hover:underline">{b.owner_name}</Link> : "No active owner"],
                ["Owner email", b.owner_email],
                ["Membership", <MembershipBadge key="m" status={b.membership} />],
                [b.access === "full" ? "Full access until" : "Ended", b.membership === "lifetime" ? "For life" : date(b.access_until)],
                ["Needs", b.attention ? <Attention key="a" text={b.attention} /> : "Nothing"],
                ["Last sign-in by anyone", date(b.last_active_at)],
              ]} />
              {b.owner_id && <p className="mt-4 text-sm text-muted-foreground">Invoices, payments and trial changes are on the <Link href={`/admin/users/${b.owner_id}`} className="font-semibold text-foreground hover:underline">owner&apos;s page</Link>.</p>}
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
            <CardHeader><CardTitle>People</CardTitle></CardHeader>
            <Table>
              <THead><TR><TH>Person</TH><TH>Role</TH><TH>Access</TH><TH>Membership</TH><TH>Two-step</TH><TH /></TR></THead>
              <TBody>
                {members.map((m) => (
                  <TR key={m.user_id}>
                    <TD><Link href={`/admin/users/${m.user_id}`} className="font-medium hover:underline">{m.full_name}</Link><p className="text-xs text-muted-foreground">{m.email}</p></TD>
                    <TD>{roleLabel(m.role)}</TD>
                    <TD><StatusBadge status={m.status} /></TD>
                    <TD>{m.role === "owner" ? <MembershipBadge status={m.membership} /> : <span className="text-xs text-muted-foreground">works under the owner</span>}</TD>
                    <TD>{m.mfa_enabled ? <Badge tone="good"><ShieldCheck className="size-3" aria-hidden /> on</Badge> : <span className="text-muted-foreground">off</span>}</TD>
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

      {dialog === "add" && <AddMemberDialog b={b} onClose={close} />}
      {dialog && typeof dialog === "object" && <MemberDialog b={b} m={dialog.member} onClose={close} />}
    </>
  );
}
