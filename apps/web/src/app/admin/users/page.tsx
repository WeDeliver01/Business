"use client";
import { ShieldCheck } from "lucide-react";
import Link from "next/link";
import { Suspense } from "react";
import { MembershipBadge } from "@/components/admin/shell";
import { FilterBar, FilterSearch, FilterSelect } from "@/components/data/filter-bar";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useFilters } from "@/lib/hooks/search-params";

const keys = ["q", "status"] as const;

export default function AdminUsersPage() {
  return <Suspense><Users /></Suspense>;
}

function Users() {
  const { values, set, query } = useFilters(keys);
  const { data, isPending, error } = $api.useQuery("get", "/api/v1/admin/users", { params: { query } });
  const rows = data?.data ?? [];
  return (
    <>
      <PageHeader eyebrow="Platform console" title="People" description="Every account with its membership. Open one to see its invoices, give more trial time, unlock it, sign it out everywhere or reset its two-step sign-in." />
      <FilterBar active={!!(values.q || values.status)} onClear={() => set({ q: "", status: "" })}>
        <FilterSearch value={values.q} onChange={(q) => set({ q })} placeholder="Name, email or invoice" />
        <FilterSelect label="Membership" value={values.status} onChange={(status) => set({ status })} options={[
          { value: "", label: "Everyone" }, { value: "owners", label: "Business owners" }, { value: "trialing", label: "On trial" },
          { value: "active", label: "Paid monthly" }, { value: "lifetime", label: "Lifetime" }, { value: "lapsed", label: "Lapsed" },
        ]} />
      </FilterBar>
      <ErrorNote error={error} />
      <Card>
        {isPending ? <Skeleton className="m-6 h-64" /> : rows.length === 0 ? <Empty title="Nobody matches" /> : (
          <Table>
            <THead><TR><TH>Person</TH><TH>Membership</TH><TH>Until</TH><TH numeric>Owns</TH><TH>Two-step</TH><TH>Last sign-in</TH></TR></THead>
            <TBody>{rows.map((u) => (
              <TR key={u.id}>
                <TD>
                  <Link href={`/admin/users/${u.id}`} className="font-medium hover:underline">{u.full_name}</Link>
                  {u.platform_admin && <Badge tone="dark" className="ml-2">platform admin</Badge>}
                  {u.locked_until && <Badge tone="critical" className="ml-2">locked</Badge>}
                  <p className="text-xs text-muted-foreground">{u.email}</p>
                </TD>
                <TD><MembershipBadge status={u.membership} />{u.open_invoice && <p className="text-xs text-warning">Invoice {u.open_invoice} waiting</p>}</TD>
                <TD>{u.membership === "lifetime" ? <span className="text-muted-foreground">For life</span> : date(u.access_until)}</TD>
                <TD numeric>{u.owns}</TD>
                <TD>{u.mfa_enabled ? <Badge tone="good"><ShieldCheck className="size-3" aria-hidden /> on</Badge> : <span className="text-muted-foreground">off</span>}</TD>
                <TD>{date(u.last_login_at)}</TD>
              </TR>
            ))}</TBody>
          </Table>
        )}
      </Card>
    </>
  );
}
