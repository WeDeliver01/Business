"use client";
import { ClipboardList, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { FilterBar, FilterSelect } from "@/components/data/filter-bar";
import { ProcurementNav } from "@/components/docs/navs";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { blankLine, type SimpleLine, SimpleLines } from "@/components/forms/simple-lines";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient } from "@/lib/api/client";
import { date, money, parseCents } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useCostCentres, useProjects } from "@/lib/hooks/lookups";
import { useFilters } from "@/lib/hooks/search-params";

export default function RequestsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const { values, set, query } = useFilters(["status"] as const);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/purchase-requests", { params: { path, query } });
  const [adding, setAdding] = useState(false);
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader title="Procurement" description="Anyone with request rights can ask for something. An approver decides; quotes are compared on landed cost."
        actions={can("procurement.request") && <Button onClick={() => setAdding(true)}><Plus /> New request</Button>} />
      <ProcurementNav />
      <FilterBar>
        <FilterSelect label="Status" value={values.status} onChange={(status) => set({ status })}
          options={[{ value: "", label: "Any status" }, ...["submitted", "approved", "rejected", "ordered", "cancelled"].map((s) => ({ value: s, label: s[0]!.toUpperCase() + s.slice(1) }))]} />
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty icon={ClipboardList} title="No purchase requests" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Request</TH><TH>Requested by</TH><TH>Needed by</TH><TH>Quotes</TH><TH>Status</TH><TH numeric>Estimate</TH></TR></THead>
            <TBody>
              {rows.map((r) => (
                <TR key={r.id} className="relative">
                  <TD>
                    <Link href={`/b/${businessID}/procurement/requests/${r.id}`} className="font-medium after:absolute after:inset-0 hover:underline">{r.number}</Link>
                    <span className="block max-w-md truncate text-xs text-muted-foreground">{(r.lines ?? []).map((l) => l.description).join(", ")}</span>
                  </TD>
                  <TD className="text-muted-foreground">{r.requested_by_name}<span className="block text-xs">{date(r.created_at)}</span></TD>
                  <TD>{r.needed_by ? date(r.needed_by) : "-"}</TD>
                  <TD className="tabular">{r.quote_count}</TD>
                  <TD><StatusBadge status={r.status} /></TD>
                  <TD numeric>{money(r.estimated_cents)}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {adding && <RequestDialog onClose={() => setAdding(false)} />}
    </>
  );
}

function RequestDialog({ onClose }: { onClose: () => void }) {
  const { businessID, path } = useBiz();
  const router = useRouter();
  const centres = useCostCentres().data?.data ?? [];
  const projects = useProjects().data?.data ?? [];
  const [lines, setLines] = useState<SimpleLine[]>([blankLine()]);
  const [v, setV] = useState({ justification: "", needed_by: "", cost_centre_id: "", project_id: "" });
  return (
    <FormDialog wide title="New purchase request" submitLabel="Submit request" success="Request submitted" onClose={onClose}
      onSubmit={async () => {
        const { data } = await fetchClient.POST("/api/v1/businesses/{businessID}/purchase-requests", {
          params: { path },
          body: {
            justification: orNull(v.justification), needed_by: orNull(v.needed_by), cost_centre_id: orNull(v.cost_centre_id), project_id: orNull(v.project_id),
            lines: lines.map((l) => ({ description: l.description, quantity: l.quantity, estimated_unit_cents: l.price.trim() ? parseCents(l.price) : null })),
          },
        });
        if (data) router.push(`/b/${businessID}/procurement/requests/${data.id}`);
      }}>
      <SimpleLines lines={lines} onChange={setLines} priceLabel="Estimate each" />
      <Field label="Why it is needed" htmlFor="rq-why"><Textarea id="rq-why" rows={2} value={v.justification} onChange={(e) => setV({ ...v, justification: e.target.value })} /></Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Needed by" htmlFor="rq-by"><Input id="rq-by" type="date" value={v.needed_by} onChange={(e) => setV({ ...v, needed_by: e.target.value })} /></Field>
        <Field label="Cost centre" htmlFor="rq-cc"><Select id="rq-cc" value={v.cost_centre_id} onChange={(e) => setV({ ...v, cost_centre_id: e.target.value })}><option value="">None</option>{centres.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Project" htmlFor="rq-proj"><Select id="rq-proj" value={v.project_id} onChange={(e) => setV({ ...v, project_id: e.target.value })}><option value="">None</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
      </div>
    </FormDialog>
  );
}
