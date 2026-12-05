"use client";
import { Plus, Truck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { FilterBar, FilterSearch } from "@/components/data/filter-bar";
import { SuppliersNav } from "@/components/docs/navs";
import { SupplierDialog } from "@/components/docs/supplier-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { money } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";

export default function SuppliersPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const { values, set, query } = useFilters(["q", "archived"] as const);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/suppliers", { params: { path, query: { q: query.q, ...(values.archived ? { include_archived: "true" } : {}) } } });
  const [adding, setAdding] = useState(false);
  const rows = q.data?.data ?? [];
  const b = `/b/${businessID}`;
  return (
    <>
      <PageHeader title="Suppliers" description="Who you buy from, what you owe them and what you have spent with them in the last 12 months."
        actions={can("procurement.manage") && <Button onClick={() => setAdding(true)}><Plus /> New supplier</Button>} />
      <SuppliersNav />
      <FilterBar>
        <FilterSearch value={values.q} onChange={(v) => set({ q: v })} placeholder="Name or category" />
        <label className="flex h-9 items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={!!values.archived} onChange={(e) => set({ archived: e.target.checked ? "1" : "" })} /> Show archived</label>
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-60" /></div> : rows.length === 0 ? <Empty icon={Truck} title="No suppliers" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Supplier</TH><TH>Terms</TH><TH numeric>Spend, 12 months</TH><TH numeric>Owed</TH><TH numeric>Overdue</TH></TR></THead>
            <TBody>
              {rows.map((s) => (
                <TR key={s.id} className="relative">
                  <TD>
                    <Link href={`${b}/suppliers/${s.id}`} className="font-medium after:absolute after:inset-0 hover:underline">{s.name}</Link>
                    {!s.is_active && <Badge className="ml-2">archived</Badge>}
                    {s.category && <span className="block text-xs text-muted-foreground">{s.category}</span>}
                  </TD>
                  <TD className="text-muted-foreground">{s.payment_terms_days} days{s.lead_time_days !== null && ` · ${s.lead_time_days}d lead`}</TD>
                  <TD numeric>{money(s.spend_12m_cents)}</TD>
                  <TD numeric className="font-medium">{s.outstanding_cents ? money(s.outstanding_cents) : <span className="text-muted-foreground">-</span>}</TD>
                  <TD numeric className={s.overdue_cents ? "font-semibold text-critical" : "text-muted-foreground"}>{s.overdue_cents ? money(s.overdue_cents) : "-"}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {adding && <SupplierDialog onClose={() => setAdding(false)} />}
    </>
  );
}
