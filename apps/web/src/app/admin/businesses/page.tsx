"use client";
import Link from "next/link";
import { Suspense } from "react";
import { Attention, planLabel, SubStatus } from "@/components/admin/shell";
import { FilterBar, FilterSearch, FilterSelect } from "@/components/data/filter-bar";
import { PageHeader } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { useFilters } from "@/lib/hooks/search-params";

const keys = ["q", "status"] as const;

export default function AdminBusinessesPage() {
  return <Suspense><Businesses /></Suspense>;
}

function Businesses() {
  const { values, set, query } = useFilters(keys);
  const { data, isPending, error } = $api.useQuery("get", "/api/v1/admin/businesses", { params: { query } });
  const rows = data?.data ?? [];
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Businesses" description="Every business on the platform with its plan, payment reference and owner. Open one to record a payment or change its access." />
      <FilterBar active={!!(values.q || values.status)} onClear={() => set({ q: "", status: "" })}>
        <FilterSearch value={values.q} onChange={(q) => set({ q })} placeholder="Name, reference or owner email" />
        <FilterSelect label="Status" value={values.status} onChange={(status) => set({ status })} options={[
          { value: "", label: "All" }, { value: "attention", label: "Needs attention" }, { value: "trialing", label: "On trial" },
          { value: "active", label: "Paying" }, { value: "past_due", label: "Overdue" }, { value: "suspended", label: "Suspended" }, { value: "cancelled", label: "Cancelled" },
        ]} />
      </FilterBar>
      <ErrorNote error={error} />
      <Card>
        {isPending ? <Skeleton className="m-6 h-64" /> : rows.length === 0 ? <Empty title="No businesses match" /> : (
          <Table>
            <THead><TR><TH>Business</TH><TH>Owner</TH><TH>Plan</TH><TH>Status</TH><TH>Paid to</TH><TH>Reference</TH><TH numeric>People</TH><TH>Last sign-in</TH><TH numeric>Monthly</TH></TR></THead>
            <TBody>{rows.map((b) => (
              <TR key={b.id}>
                <TD><Link href={`/admin/businesses/${b.id}`} className="font-medium hover:underline">{b.name}</Link><p className="text-xs text-muted-foreground">Joined {date(b.created_at)}</p></TD>
                <TD>{b.owner_name}<p className="text-xs text-muted-foreground">{b.owner_email}</p></TD>
                <TD>{planLabel[b.plan]}</TD>
                <TD><SubStatus status={b.status} suspended={!!b.suspended_at} /><div><Attention text={b.attention} /></div></TD>
                <TD>{b.status === "trialing" ? <span className="text-muted-foreground">Trial to {date(b.trial_ends_at)}</span> : date(b.current_period_end)}</TD>
                <TD className="font-mono text-xs">{b.payment_reference}</TD>
                <TD numeric>{b.members}</TD>
                <TD>{date(b.last_active_at)}</TD>
                <TD numeric>{money(b.monthly_fee_cents)}</TD>
              </TR>
            ))}</TBody>
          </Table>
        )}
      </Card>
      <p className="mt-3 text-xs text-muted-foreground">{rows.length} {rows.length === 1 ? "business" : "businesses"}</p>
    </>
  );
}
