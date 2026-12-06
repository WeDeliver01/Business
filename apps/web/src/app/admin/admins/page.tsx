"use client";
import { ShieldCheck } from "lucide-react";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useMe } from "@/lib/hooks/business";

export default function AdminAdminsPage() {
  const me = useMe().data;
  const { data, isPending, error } = $api.useQuery("get", "/api/v1/admin/admins", {});
  const rows = data?.data ?? [];
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Platform admins" description="People who can use this console. They need an account first, and two-step sign-in to get in." />
      <ErrorNote error={error} />
      <Card>
        {isPending ? <Skeleton className="m-6 h-40" /> : (
          <Table>
            <THead><TR><TH>Person</TH><TH>Two-step</TH><TH>Last sign-in</TH></TR></THead>
            <TBody>{rows.map((a) => (
              <TR key={a.user_id}>
                <TD><span className="font-medium">{a.full_name}</span>{a.user_id === me?.id && <Badge tone="accent" className="ml-2">you</Badge>}<p className="text-xs text-muted-foreground">{a.email}</p></TD>
                <TD>{a.mfa_enabled ? <Badge tone="good"><ShieldCheck className="size-3" aria-hidden /> on</Badge> : <Badge tone="warning">off, cannot get in</Badge>}</TD>
                <TD>{date(a.last_login_at)}</TD>
              </TR>
            ))}</TBody>
          </Table>
        )}
      </Card>
      <Card className="mt-6">
        <CardContent className="grid gap-2 p-6 text-sm">
          <p className="font-semibold">Adding or removing an admin</p>
          <p className="text-muted-foreground">Only someone with access to the server can do it, so a stolen console sign-in cannot create more admins. The person registers in the web app first, then on the server:</p>
          <pre className="overflow-x-auto rounded-lg bg-muted px-4 py-3 font-mono text-xs">cd ~/business && docker compose exec api /api grant-admin their@email.co.za</pre>
          <p className="text-muted-foreground">Use <span className="font-mono">revoke-admin</span> to remove someone and <span className="font-mono">list-admins</span> to list them.</p>
        </CardContent>
      </Card>
    </>
  );
}
