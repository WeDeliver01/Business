"use client";
import { LogOut, ShieldOff, Unlock } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { roleLabel } from "@/components/admin/dialogs";
import { planLabel, SubStatus } from "@/components/admin/shell";
import { FormDialog } from "@/components/forms/form-dialog";
import { BackLink, DetailList } from "@/components/biz/detail";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient } from "@/lib/api/client";
import { date } from "@/lib/format";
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
  if (error) return <><BackLink href="/admin/users">People</BackLink><ErrorNote error={error} /></>;
  if (!u) return <div className="grid gap-4"><Skeleton className="h-9 w-64" /><Skeleton className="h-64" /></div>;
  const self = me?.id === u.id;
  const memberships = u.memberships ?? [], events = u.events ?? [];
  return (
    <>
      <BackLink href="/admin/users">People</BackLink>
      <PageHeader title={u.full_name} description={u.email}
        actions={self ? <p className="text-sm text-muted-foreground">This is you. Use your own security settings.</p> : <>
          {u.locked_until && <Button variant="secondary" onClick={() => setAction("unlock")}><Unlock /> Unlock</Button>}
          <Button variant="secondary" onClick={() => setAction("sign-out")}><LogOut /> Sign out everywhere</Button>
          {u.mfa_enabled && <Button variant="secondary" onClick={() => setAction("reset-mfa")}><ShieldOff /> Reset two-step</Button>}
        </>} />
      <div className="grid gap-6 xl:grid-cols-[2fr_3fr]">
        <div className="grid content-start gap-6">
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
        <Card>
          <CardHeader><CardTitle>Businesses</CardTitle></CardHeader>
          {memberships.length === 0 ? <Empty title="Not in any business" body="They registered but have not created or joined a business." /> : (
            <Table>
              <THead><TR><TH>Business</TH><TH>Role</TH><TH>Access</TH><TH>Plan</TH></TR></THead>
              <TBody>{memberships.map((m) => (
                <TR key={m.business_id}>
                  <TD><Link href={`/admin/businesses/${m.business_id}`} className="font-medium hover:underline">{m.name}</Link></TD>
                  <TD>{roleLabel(m.role)}</TD>
                  <TD><StatusBadge status={m.status} /></TD>
                  <TD>{planLabel[m.plan]} <SubStatus status={m.plan_status} suspended={!!m.suspended_at} /></TD>
                </TR>
              ))}</TBody>
            </Table>
          )}
        </Card>
      </div>
      {action && (
        <FormDialog title={copy[action].title} submitLabel={copy[action].label} success={copy[action].done} onClose={() => setAction(null)}
          onSubmit={() => fetchClient.POST(`/api/v1/admin/users/{userID}/${action}`, { params: { path: { userID: u.id } } })}>
          <p className="text-sm text-muted-foreground">{copy[action].body}</p>
        </FormDialog>
      )}
    </>
  );
}
