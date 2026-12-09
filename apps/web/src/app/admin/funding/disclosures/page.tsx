"use client";
import { FundingAdminNav } from "@/components/admin/funding";
import { categoryLabels } from "@/components/funding/labels";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";

export default function DisclosuresPage() {
  const q = $api.useQuery("get", "/api/v1/admin/funding/disclosures");
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Disclosure log" description="Every attempt to share a business's information with a funder, including those the checks refused. The package itself is not stored; its SHA-256 fingerprint is." />
      <FundingAdminNav />
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <Skeleton className="m-6 h-64" /> : rows.length === 0 ? <Empty title="Nothing has been shared" /> : (
          <Table>
            <THead><TR><TH>When</TH><TH>Business</TH><TH>Recipient</TH><TH>Information</TH><TH>Outcome</TH><TH>Fingerprint</TH></TR></THead>
            <TBody>{rows.map((d) => (
              <TR key={d.id}>
                <TD>{date(d.disclosed_at)}<p className="text-xs text-muted-foreground">{d.disclosed_by ?? "System"}</p></TD>
                <TD>{d.business_name}</TD>
                <TD>{d.recipient_name ?? "Unknown"}<p className="text-xs text-muted-foreground">{d.transfer_method}</p></TD>
                <TD className="text-sm">{(d.data_categories ?? []).map((c) => categoryLabels[c] ?? c).join(", ")}</TD>
                <TD><Badge tone={d.outcome === "succeeded" ? "good" : d.outcome === "rejected" ? "warning" : "critical"}>{d.outcome}</Badge>{d.reason && <p className="text-xs text-muted-foreground">{d.reason}</p>}</TD>
                <TD className="max-w-40 truncate font-mono text-xs" title={d.package_sha256 ?? ""}>{d.package_sha256 ?? "None"}</TD>
              </TR>
            ))}</TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
