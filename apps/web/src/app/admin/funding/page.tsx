"use client";
import { Download } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { FundingAdminNav, statusOptions } from "@/components/admin/funding";
import { FilterBar, FilterSearch, FilterSelect } from "@/components/data/filter-bar";
import { fundingTypeLabels, interestTone, purposeLabels } from "@/components/funding/labels";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { useFilters } from "@/lib/hooks/search-params";

const keys = ["q", "status", "funding_type", "purpose", "industry"] as const;

export default function AdminFundingPage() {
  return <Suspense><Funding /></Suspense>;
}

function Funding() {
  const { values, set, query } = useFilters(keys);
  const overview = $api.useQuery("get", "/api/v1/admin/funding/overview");
  const list = $api.useQuery("get", "/api/v1/admin/funding/interests", { params: { query } });
  const o = overview.data;
  const rows = list.data?.data ?? [];
  const exportHref = `/api/v1/admin/funding/interests/export?${new URLSearchParams(Object.entries(query).filter(([, v]) => v) as [string, string][]).toString()}`;
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Funding" description="Funding interest registered by businesses. Nothing here is sent to a funder; sharing needs the business's own authorisation."
        actions={<Button asChild variant="secondary"><a href={exportHref}><Download /> Export CSV</a></Button>} />
      <FundingAdminNav />
      <ErrorNote error={overview.error ?? list.error} className="mb-4" />
      {o ? (
        <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          <Tile label="Open interests" value={String(o.open_interests)} note={`${o.total_interests} in total, ${o.new_last_30_days} in the last 30 days`} />
          <Tile label="Requested, open" value={money(o.requested_open_cents, { whole: true })} />
          <Tile label="Review permissions" value={String(o.review_permissions)} note="Businesses letting the team read a summary" />
          <Tile label="Funding update opt-ins" value={String(o.funding_updates_opt_ins)} note={`Marketplace ${o.features.funding_marketplace ? "on" : "off"}, sharing ${o.features.third_party_sharing ? "on" : "off"}`} />
        </div>
      ) : <Skeleton className="mb-6 h-24" />}
      <FilterBar active={keys.some((k) => values[k])} onClear={() => set({ q: "", status: "", funding_type: "", purpose: "", industry: "" })}>
        <FilterSearch value={values.q} onChange={(q) => set({ q })} placeholder="Business, reference or contact" />
        <FilterSelect label="Status" value={values.status} onChange={(status) => set({ status })} options={statusOptions} />
        <FilterSelect label="Type" value={values.funding_type} onChange={(funding_type) => set({ funding_type })}
          options={[{ value: "", label: "All" }, ...Object.entries(fundingTypeLabels).map(([value, label]) => ({ value, label }))]} />
        <FilterSelect label="Purpose" value={values.purpose} onChange={(purpose) => set({ purpose })}
          options={[{ value: "", label: "All" }, ...Object.entries(purposeLabels).map(([value, label]) => ({ value, label }))]} />
        {(o?.by_industry ?? []).length > 0 && (
          <FilterSelect label="Industry" value={values.industry} onChange={(industry) => set({ industry })}
            options={[{ value: "", label: "All" }, ...(o?.by_industry ?? []).map((c) => ({ value: c.key, label: c.key || "Not set" }))]} />
        )}
      </FilterBar>
      <Card>
        {list.isPending ? <Skeleton className="m-6 h-64" /> : rows.length === 0 ? <Empty title="No funding interest matches" /> : (
          <Table>
            <THead><TR><TH>Reference</TH><TH>Business</TH><TH numeric>Amount</TH><TH>Type and purpose</TH><TH>Status</TH><TH>Review</TH><TH>Registered</TH></TR></THead>
            <TBody>{rows.map((i) => (
              <TR key={i.id}>
                <TD><Link href={`/admin/funding/interests/${i.id}`} className="font-mono font-medium hover:underline">{i.reference}</Link></TD>
                <TD>{i.business_name}<p className="text-xs text-muted-foreground">{i.industry || "Industry not set"}</p></TD>
                <TD numeric>{money(i.requested_amount_cents, { whole: true })}</TD>
                <TD>{fundingTypeLabels[i.funding_type] ?? i.funding_type}<p className="text-xs text-muted-foreground">{purposeLabels[i.funding_purpose] ?? i.funding_purpose}</p></TD>
                <TD><Badge tone={interestTone[i.status] ?? "neutral"}>{i.status_label}</Badge></TD>
                <TD>{i.review_permission ? <Badge tone="good">Allowed</Badge> : <span className="text-muted-foreground">No</span>}</TD>
                <TD>{date(i.created_at)}</TD>
              </TR>
            ))}</TBody>
          </Table>
        )}
      </Card>
      <p className="mt-3 text-xs text-muted-foreground">{rows.length} shown</p>
    </>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <Card><CardContent className="pt-6">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="tabular mt-1 text-2xl font-semibold">{value}</p>
      {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
    </CardContent></Card>
  );
}
