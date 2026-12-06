"use client";
import Link from "next/link";
import { Suspense } from "react";
import { AccessBadge, Attention, MembershipBadge } from "@/components/admin/shell";
import { FilterBar, FilterSearch, FilterSelect } from "@/components/data/filter-bar";
import { PageHeader } from "@/components/shell/page-header";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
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
      <PageHeader eyebrow="Platform console" title="Businesses" description="Every business on the platform. A business has full access while one of its owners is a member; when that lapses it is read-only until they pay." />
      <FilterBar active={!!(values.q || values.status)} onClear={() => set({ q: "", status: "" })}>
        <FilterSearch value={values.q} onChange={(q) => set({ q })} placeholder="Name or owner" />
        <FilterSelect label="Membership" value={values.status} onChange={(status) => set({ status })} options={[
          { value: "", label: "All" }, { value: "attention", label: "Needs attention" }, { value: "trialing", label: "On trial" },
          { value: "active", label: "Paid monthly" }, { value: "lifetime", label: "Lifetime" }, { value: "lapsed", label: "Read-only (lapsed)" },
        ]} />
      </FilterBar>
      <ErrorNote error={error} />
      <Card>
        {isPending ? <Skeleton className="m-6 h-64" /> : rows.length === 0 ? <Empty title="No businesses match" /> : (
          <Table>
            <THead><TR><TH>Business</TH><TH>Owner</TH><TH>Membership</TH><TH>Access</TH><TH>Until</TH><TH numeric>People</TH><TH>Last sign-in</TH></TR></THead>
            <TBody>{rows.map((b) => (
              <TR key={b.id}>
                <TD><Link href={`/admin/businesses/${b.id}`} className="font-medium hover:underline">{b.name}</Link><p className="text-xs text-muted-foreground">Joined {date(b.created_at)}</p></TD>
                <TD>{b.owner_id ? <Link href={`/admin/users/${b.owner_id}`} className="hover:underline">{b.owner_name}</Link> : <span className="text-muted-foreground">No active owner</span>}<p className="text-xs text-muted-foreground">{b.owner_email}</p></TD>
                <TD><MembershipBadge status={b.membership} /><div><Attention text={b.attention} /></div></TD>
                <TD><AccessBadge access={b.access} /></TD>
                <TD>{b.membership === "lifetime" ? <span className="text-muted-foreground">For life</span> : date(b.access_until)}</TD>
                <TD numeric>{b.members}</TD>
                <TD>{date(b.last_active_at)}</TD>
              </TR>
            ))}</TBody>
          </Table>
        )}
      </Card>
      <p className="mt-3 text-xs text-muted-foreground">{rows.length} {rows.length === 1 ? "business" : "businesses"}</p>
    </>
  );
}
