"use client";
import { Handshake, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { LeadDialog, leadSources, useStages } from "@/components/biz/crm";
import { FilterBar, FilterSearch, FilterSelect } from "@/components/data/filter-bar";
import { CRMNav } from "@/components/docs/navs";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { count, date, money, today } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

const keys = ["status", "stage_id", "owner", "due", "source", "q", "created", "customer_id"] as const;

export default function LeadsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const router = useRouter();
  const sp = useSearchParams();
  const { values, set, query } = useFilters(keys);
  const stages = useStages().data?.data ?? [];
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/leads", { params: { path, query } });
  const [adding, setAdding] = useState(sp.get("new") === "1");
  const rows = q.data?.data ?? [];
  const total = rows.reduce((a, l) => a + (l.estimated_value_cents ?? 0), 0);
  const t = today();
  return (
    <>
      <PageHeader title="Leads" description="Everyone who might buy, with the next step and who owns it."
        actions={can("crm.manage") && <Button onClick={() => setAdding(true)}><Plus /> New lead</Button>} />
      <CRMNav />
      <FilterBar active={Object.keys(query).length > 0} onClear={() => set(Object.fromEntries(keys.map((k) => [k, ""])))}>
        <FilterSearch value={values.q} onChange={(v) => set({ q: v })} placeholder="Name, company, email" />
        <FilterSelect label="Status" value={values.status} onChange={(v) => set({ status: v })}
          options={[{ value: "", label: "Open" }, { value: "won", label: "Won" }, { value: "lost", label: "Lost" }, { value: "archived", label: "Archived" }, { value: "all", label: "All" }]} />
        <FilterSelect label="Stage" value={values.stage_id} onChange={(v) => set({ stage_id: v })}
          options={[{ value: "", label: "Any stage" }, ...stages.map((s) => ({ value: s.id, label: s.name }))]} />
        <FilterSelect label="Owner" value={values.owner} onChange={(v) => set({ owner: v })} options={[{ value: "", label: "Anyone" }, { value: "me", label: "Mine" }]} />
        <FilterSelect label="Next step" value={values.due} onChange={(v) => set({ due: v })}
          options={[{ value: "", label: "Any time" }, { value: "overdue", label: "Overdue" }, { value: "today", label: "Today" }, { value: "week", label: "Next 7 days" }]} />
        <FilterSelect label="Source" value={values.source} onChange={(v) => set({ source: v })}
          options={[{ value: "", label: "Any source" }, ...leadSources.map((s) => ({ value: s, label: s.replace(/_/g, " ") }))]} />
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? (
          <Empty icon={Handshake} title="No leads match" body="Change the filters, or capture a new lead." />
        ) : (
          <>
            <p className="border-b px-4 py-2.5 text-sm text-muted-foreground">{count(rows.length, "lead")} · {money(total, { whole: true })} estimated</p>
            <Table>
              <THead><TR className="hover:bg-transparent"><TH>Lead</TH><TH>Stage</TH><TH>Next step</TH><TH>Owner</TH><TH>Source</TH><TH numeric>Value</TH></TR></THead>
              <TBody>
                {rows.map((l) => (
                  <TR key={l.id} className="relative">
                    <TD>
                      <Link href={`/b/${businessID}/crm/leads/${l.id}`} className="font-medium after:absolute after:inset-0 hover:underline">{l.contact_name}</Link>
                      <span className="block text-xs text-muted-foreground">{[l.number, l.company].filter(Boolean).join(" · ")}</span>
                    </TD>
                    <TD>{l.outcome === "open" ? <Badge>{l.stage_name}</Badge> : <StatusBadge status={l.outcome} />}{l.archived_at && <Badge className="ml-1">archived</Badge>}</TD>
                    <TD className={cn(l.next_action_date && l.next_action_date < t && l.outcome === "open" && "font-semibold text-critical")}>
                      {l.next_action ?? "-"}{l.next_action_date && <span className="block text-xs">{date(l.next_action_date)}</span>}
                    </TD>
                    <TD className="text-muted-foreground">{l.owner_name ?? "-"}</TD>
                    <TD className="capitalize text-muted-foreground">{l.source?.replace(/_/g, " ") ?? "-"}</TD>
                    <TD numeric>{l.estimated_value_cents ? money(l.estimated_value_cents, { whole: true }) : "-"}</TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </>
        )}
      </Card>
      {adding && <LeadDialog onClose={() => { setAdding(false); if (sp.get("new")) router.replace(`/b/${businessID}/crm/leads`); }} />}
    </>
  );
}
