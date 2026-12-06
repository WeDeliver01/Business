"use client";
import { ShieldCheck, UserPlus } from "lucide-react";
import { useState } from "react";
import { FormDialog } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useMe } from "@/lib/hooks/business";

export default function AdminAdminsPage() {
  const me = useMe().data;
  const { data, isPending, error } = $api.useQuery("get", "/api/v1/admin/admins", {});
  const [dialog, setDialog] = useState<"add" | Schemas["Admin"] | null>(null);
  const [email, setEmail] = useState("");
  const rows = data?.data ?? [];
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Platform admins" description="People who can use this console. They need an account first, and two-step sign-in to get in."
        actions={<Button onClick={() => setDialog("add")}><UserPlus /> Add an admin</Button>} />
      <ErrorNote error={error} />
      <Card>
        {isPending ? <Skeleton className="m-6 h-40" /> : (
          <Table>
            <THead><TR><TH>Person</TH><TH>Two-step</TH><TH>Last sign-in</TH><TH>Added</TH><TH /></TR></THead>
            <TBody>{rows.map((a) => (
              <TR key={a.user_id}>
                <TD><span className="font-medium">{a.full_name}</span>{a.user_id === me?.id && <Badge tone="accent" className="ml-2">you</Badge>}<p className="text-xs text-muted-foreground">{a.email}</p></TD>
                <TD>{a.mfa_enabled ? <Badge tone="good"><ShieldCheck className="size-3" aria-hidden /> on</Badge> : <Badge tone="warning">off, cannot get in</Badge>}</TD>
                <TD>{date(a.last_login_at)}</TD>
                <TD>{date(a.created_at)}{a.granted_by ? ` by ${a.granted_by}` : " from the command line"}</TD>
                <TD numeric>{a.user_id !== me?.id && <Button size="sm" variant="ghost" onClick={() => setDialog(a)}>Remove</Button>}</TD>
              </TR>
            ))}</TBody>
          </Table>
        )}
      </Card>
      {dialog === "add" && (
        <FormDialog title="Add a platform admin" submitLabel="Add" success="Platform admin added" onClose={() => { setDialog(null); setEmail(""); }} disabled={!email.includes("@")}
          description="They can then manage every business's plan, billing and access. Their account must exist already."
          onSubmit={() => fetchClient.POST("/api/v1/admin/admins", { body: { email } })}>
          <Field label="Email of their account" htmlFor="adm-email"><Input id="adm-email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
        </FormDialog>
      )}
      {dialog && typeof dialog === "object" && (
        <FormDialog title={`Remove ${dialog.full_name}`} submitLabel="Remove" success="Platform admin removed" onClose={() => setDialog(null)}
          description="They keep their account and their own businesses, but lose the console straight away."
          onSubmit={() => fetchClient.DELETE("/api/v1/admin/admins/{userID}", { params: { path: { userID: dialog.user_id } } })}>
          <span />
        </FormDialog>
      )}
    </>
  );
}
