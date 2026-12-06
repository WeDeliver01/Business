"use client";
import Link from "next/link";
import { actionLabel } from "@/components/admin/shell";
import { PageHeader } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";

/** Plain words for the detail of a console action, without dumping JSON. */
function detailText(d: unknown): string {
  if (!d || typeof d !== "object") return "";
  const o = d as Record<string, unknown>;
  if (typeof o.amount_cents === "number") return `R${(o.amount_cents / 100).toFixed(2)} for ${o.months} month(s), paid to ${o.paid_up_to}`;
  if (o.reason) return String(o.reason);
  if (o.email) return `${o.email}${o.role ? `, ${String(o.role).replace(/_/g, " ")}` : ""}`;
  if (o.after && typeof o.after === "object") return Object.entries(o.after as Record<string, unknown>).filter(([, v]) => v).map(([k, v]) => `${k.replace(/_/g, " ")} ${String(v).slice(0, 10)}`).join(", ");
  return "";
}

export default function AdminAuditPage() {
  const { data, isPending, error } = $api.useQuery("get", "/api/v1/admin/audit", {});
  const rows = data?.data ?? [];
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Console log" description="Every change made from the console or the command line, newest first. It cannot be edited or deleted." />
      <ErrorNote error={error} />
      <Card>
        {isPending ? <Skeleton className="m-6 h-64" /> : rows.length === 0 ? <Empty title="Nothing yet" /> : (
          <Table>
            <THead><TR><TH>When</TH><TH>Who</TH><TH>What</TH><TH>Business</TH><TH>Detail</TH><TH>IP</TH></TR></THead>
            <TBody>{rows.map((a) => (
              <TR key={a.id}>
                <TD className="whitespace-nowrap">{new Date(a.created_at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" })}</TD>
                <TD>{a.actor}</TD>
                <TD className="font-medium">{actionLabel(a.action)}</TD>
                <TD>{a.business_id ? <Link href={`/admin/businesses/${a.business_id}`} className="hover:underline">{a.business_name}</Link> : a.target_type === "user" && a.target_id ? <Link href={`/admin/users/${a.target_id}`} className="hover:underline">Person</Link> : null}</TD>
                <TD className="max-w-sm text-muted-foreground">{detailText(a.detail)}</TD>
                <TD className="font-mono text-xs text-muted-foreground">{a.ip}</TD>
              </TR>
            ))}</TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
