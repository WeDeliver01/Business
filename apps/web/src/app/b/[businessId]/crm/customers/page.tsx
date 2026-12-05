"use client";
import { Plus, Search } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { PersonSelect } from "@/components/biz/people";
import { ContactDialog } from "@/components/docs/contact-dialog";
import { CRMNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

const keys = ["q", "owner", "tag", "untouched", "include_archived"] as const;

export default function CustomerRelationshipsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const f = useFilters(keys);
  const [adding, setAdding] = useState(false);
  const query = { ...f.query, untouched: f.values.untouched ? Number(f.values.untouched) : undefined };
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/crm/customers", { params: { path, query } });
  const rows = q.data?.data ?? [];
  const b = `/b/${businessID}`;
  const [now] = useState(() => Date.now());
  const filtered = Object.values(f.query).some(Boolean);
  return (
    <>
      <PageHeader eyebrow="Customers" title="Customer relationships" description="Who you work with, who looks after them, and how recently you were in touch. Balances and invoices live in Finance."
        actions={(can("crm.manage") || can("sales.manage")) && <Button onClick={() => setAdding(true)}><Plus /> New customer</Button>} />
      <CRMNav />
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <label className="relative">
          <span className="sr-only">Search customers</span>
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-muted-foreground" />
          <Input className="h-9 w-64 pl-9" placeholder="Name, email or phone" defaultValue={f.values.q} onKeyDown={(e) => e.key === "Enter" && f.set({ q: e.currentTarget.value })} onBlur={(e) => f.set({ q: e.target.value })} />
        </label>
        <PersonSelect id="cr-owner" className="h-9 w-48" value={f.values.owner} onChange={(owner) => f.set({ owner })} none="Any owner" extra={[["me", "Mine"]]} aria-label="Owner" />
        <Select aria-label="Last contact" className="h-9 w-52" value={f.values.untouched} onChange={(e) => f.set({ untouched: e.target.value })}>
          <option value="">Any last contact</option>
          <option value="30">No contact in 30 days</option>
          <option value="60">No contact in 60 days</option>
          <option value="90">No contact in 90 days</option>
        </Select>
        <Input aria-label="Tag" className="h-9 w-36" placeholder="Tag" defaultValue={f.values.tag} onKeyDown={(e) => e.key === "Enter" && f.set({ tag: e.currentTarget.value.toLowerCase() })} onBlur={(e) => f.set({ tag: e.target.value.toLowerCase() })} />
        <label className="flex h-9 items-center gap-2 text-sm"><input type="checkbox" checked={f.values.include_archived === "true"} onChange={(e) => f.set({ include_archived: e.target.checked ? "true" : "" })} /> Include archived</label>
        {filtered && <Button variant="ghost" size="sm" onClick={() => f.set({ q: "", owner: "", tag: "", untouched: "", include_archived: "" })}>Clear</Button>}
      </div>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? (
          <Empty title={filtered ? "No customers match" : "No customers yet"} body={filtered ? "Try clearing a filter." : "Add a customer, or convert a won lead."} />
        ) : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Customer</TH><TH>Primary contact</TH><TH>Owner</TH><TH>Last contact</TH><TH numeric>Open leads</TH><TH numeric>Open tasks</TH><TH numeric>Projects</TH></TR></THead>
            <TBody>
              {rows.map((c) => {
                const stale = !c.last_interaction_at || now - new Date(c.last_interaction_at).getTime() > 60 * 864e5;
                return (
                  <TR key={c.id}>
                    <TD>
                      <Link href={`${b}/crm/customers/${c.id}`} className="font-medium hover:underline">{c.name}</Link>
                      {!c.is_active && <Badge className="ml-2">archived</Badge>}
                      {(c.tags ?? []).length > 0 && <div className="mt-1 flex flex-wrap gap-1">{(c.tags ?? []).map((t) => <Link key={t} href={`?tag=${encodeURIComponent(t)}`}><Badge>{t}</Badge></Link>)}</div>}
                    </TD>
                    <TD className="text-muted-foreground">{c.primary_contact ?? c.email ?? c.phone ?? "-"}</TD>
                    <TD>{c.owner_name ?? <span className="text-muted-foreground">Unassigned</span>}</TD>
                    <TD className={cn("tabular", stale ? "text-warning" : "text-muted-foreground")}>{c.last_interaction_at ? date(c.last_interaction_at) : "Never"}</TD>
                    <TD numeric><Link className="hover:underline" href={`${b}/crm/leads?customer_id=${c.id}`}>{c.open_leads}</Link></TD>
                    <TD numeric><Link className="hover:underline" href={`${b}/work/tasks?customer_id=${c.id}&view=all`}>{c.open_tasks}</Link></TD>
                    <TD numeric><Link className="hover:underline" href={`${b}/work/projects?customer_id=${c.id}`}>{c.active_projects}</Link></TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        )}
      </Card>
      <ContactDialog open={adding} onOpenChange={setAdding} kind="customer" />
    </>
  );
}
