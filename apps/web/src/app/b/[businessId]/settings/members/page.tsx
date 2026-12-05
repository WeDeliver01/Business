"use client";
import { useQueryClient } from "@tanstack/react-query";
import { ShieldCheck, UserPlus, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SettingsNav } from "@/components/docs/navs";
import { FormDialog } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient } from "@/lib/api/client";
import { date, titleCase } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan, useMe } from "@/lib/hooks/business";

const roles = ["owner", "administrator", "manager", "finance_manager", "accountant", "sales", "operations", "procurement_manager", "employee", "viewer"];

export default function MembersPage() {
  const { path } = useBiz();
  const can = useCan();
  const me = useMe().data;
  const qc = useQueryClient();
  const manage = can("members.manage");
  const members = $api.useQuery("get", "/api/v1/businesses/{businessID}/members", { params: { path } });
  const invites = $api.useQuery("get", "/api/v1/businesses/{businessID}/invitations", { params: { path } }, { enabled: manage });
  const [inviting, setInviting] = useState(false);

  async function act(fn: () => Promise<unknown>, msg: string) {
    try {
      await fn();
      toast.success(msg);
      qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    }
  }
  const pending = (invites.data?.data ?? []).filter((i) => !i.accepted_at);

  return (
    <>
      <PageHeader title="Settings" description="Who can see and change this business. Every role's access is listed under Roles."
        actions={manage && <Button onClick={() => setInviting(true)}><UserPlus /> Invite</Button>} />
      <SettingsNav />
      <ErrorNote error={members.error} className="mb-4" />
      <Card>
        {members.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Person</TH><TH>Role</TH><TH>Status</TH><TH>Last sign-in</TH>{manage && <TH className="w-px"><span className="sr-only">Actions</span></TH>}</TR></THead>
            <TBody>
              {(members.data?.data ?? []).map((m) => {
                const self = m.user_id === me?.id;
                return (
                  <TR key={m.user_id}>
                    <TD>
                      <span className="font-medium">{m.full_name}</span>{self && <Badge className="ml-2">you</Badge>}
                      {m.mfa_enabled && <ShieldCheck className="ml-1.5 inline size-3.5 text-good" aria-label="Two-step sign-in on" />}
                      <span className="block text-xs text-muted-foreground">{m.email}</span>
                    </TD>
                    <TD>
                      {manage && !self ? (
                        <Select aria-label={`Role for ${m.full_name}`} className="h-9 w-48" value={m.role}
                          onChange={(e) => act(() => fetchClient.PATCH("/api/v1/businesses/{businessID}/members/{userID}", { params: { path: { ...path, userID: m.user_id } }, body: { role: e.target.value } }), "Role changed")}>
                          {roles.map((r) => <option key={r} value={r}>{titleCase(r)}</option>)}
                        </Select>
                      ) : titleCase(m.role)}
                    </TD>
                    <TD><StatusBadge status={m.status} /></TD>
                    <TD className="text-muted-foreground">{m.last_login_at ? date(m.last_login_at) : "Never"}</TD>
                    {manage && (
                      <TD className="whitespace-nowrap text-right">
                        {!self && <>
                          <Button size="sm" variant="ghost" onClick={() => act(() => fetchClient.PATCH("/api/v1/businesses/{businessID}/members/{userID}", { params: { path: { ...path, userID: m.user_id } }, body: { status: m.status === "active" ? "suspended" : "active" } }), m.status === "active" ? "Access suspended" : "Access restored")}>
                            {m.status === "active" ? "Suspend" : "Restore"}
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => confirm(`Remove ${m.full_name} from this business?`) && act(() => fetchClient.DELETE("/api/v1/businesses/{businessID}/members/{userID}", { params: { path: { ...path, userID: m.user_id } } }), "Removed")}>Remove</Button>
                        </>}
                      </TD>
                    )}
                  </TR>
                );
              })}
            </TBody>
          </Table>
        )}
      </Card>
      {manage && pending.length > 0 && (
        <Card className="mt-6">
          <CardHeader><CardTitle>Invitations waiting</CardTitle></CardHeader>
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Email</TH><TH>Role</TH><TH>Sent</TH><TH>Expires</TH><TH className="w-px"><span className="sr-only">Revoke</span></TH></TR></THead>
            <TBody>
              {pending.map((i) => (
                <TR key={i.id}>
                  <TD>{i.email}<span className="block text-xs text-muted-foreground">by {i.invited_by}</span></TD><TD>{titleCase(i.role)}</TD><TD>{date(i.created_at)}</TD><TD>{date(i.expires_at)}</TD>
                  <TD><Button size="icon" variant="ghost" aria-label={`Revoke invitation for ${i.email}`} onClick={() => act(() => fetchClient.DELETE("/api/v1/businesses/{businessID}/invitations/{invitationID}", { params: { path: { ...path, invitationID: i.id } } }), "Invitation revoked")}><X /></Button></TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </Card>
      )}
      {inviting && <InviteDialog onClose={() => setInviting(false)} />}
    </>
  );
}

function InviteDialog({ onClose }: { onClose: () => void }) {
  const { path } = useBiz();
  const [v, setV] = useState({ email: "", role: "accountant" });
  return (
    <FormDialog title="Invite someone" description="They receive an email with a link that expires in 7 days." submitLabel="Send invitation" success="Invitation sent" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/invitations", { params: { path }, body: v })}>
      <Field label="Email" htmlFor="inv-email"><Input id="inv-email" type="email" required value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></Field>
      <Field label="Role" htmlFor="inv-role"><Select id="inv-role" value={v.role} onChange={(e) => setV({ ...v, role: e.target.value })}>{roles.filter((r) => r !== "owner").map((r) => <option key={r} value={r}>{titleCase(r)}</option>)}</Select></Field>
    </FormDialog>
  );
}
