"use client";
import { Pencil, Plus, Wrench } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { FilterBar, FilterSelect } from "@/components/data/filter-bar";
import { OperationsNav } from "@/components/docs/navs";
import { FormDialog, orNull } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { money, parseCents } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useCustomers, useProjects } from "@/lib/hooks/lookups";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

type Job = Schemas["Job"];

export default function JobsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const { values, set, query } = useFilters(["status", "project_id"] as const);
  const projects = useProjects().data?.data ?? [];
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/jobs", { params: { path, query } });
  const [editing, setEditing] = useState<Job | "new" | null>(null);
  const rows = q.data?.data ?? [];
  const b = `/b/${businessID}`;
  return (
    <>
      <PageHeader title="Operations" description="Jobs are individual pieces of work, such as an event or a call-out, priced against their quote."
        actions={can("operations.manage") && <Button onClick={() => setEditing("new")}><Plus /> New job</Button>} />
      <OperationsNav />
      <FilterBar>
        <FilterSelect label="Status" value={values.status} onChange={(status) => set({ status })}
          options={[{ value: "", label: "Any status" }, { value: "open", label: "Open" }, { value: "completed", label: "Completed" }, { value: "cancelled", label: "Cancelled" }]} />
        <FilterSelect label="Project" value={values.project_id} onChange={(project_id) => set({ project_id })}
          options={[{ value: "", label: "All projects" }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} />
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-60" /></div> : rows.length === 0 ? <Empty icon={Wrench} title="No jobs" /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Job</TH><TH>Customer</TH><TH>Status</TH><TH numeric>Quoted</TH><TH numeric>Revenue</TH><TH numeric>Cost</TH><TH numeric>Margin</TH>{can("operations.manage") && <TH className="w-px"><span className="sr-only">Edit</span></TH>}</TR></THead>
            <TBody>
              {rows.map((j) => {
                const margin = j.revenue_cents - j.cost_cents;
                return (
                  <TR key={j.id}>
                    <TD>
                      <Link href={`${b}/finance/transactions?job_id=${j.id}`} className="font-medium hover:underline">{j.name}</Link>
                      <span className="block text-xs text-muted-foreground tabular">{j.code}{j.project_id && ` · ${projects.find((p) => p.id === j.project_id)?.name ?? ""}`}</span>
                    </TD>
                    <TD className="text-muted-foreground">{j.customer_name ?? "-"}</TD>
                    <TD><StatusBadge status={j.status} /></TD>
                    <TD numeric className="text-muted-foreground">{j.quoted_cents === null ? "-" : money(j.quoted_cents)}</TD>
                    <TD numeric><Link className="hover:underline" href={`${b}/finance/transactions?job_id=${j.id}&type=revenue`}>{money(j.revenue_cents)}</Link></TD>
                    <TD numeric><Link className="hover:underline" href={`${b}/finance/transactions?job_id=${j.id}&type=expense`}>{money(j.cost_cents)}</Link></TD>
                    <TD numeric className={cn("font-semibold", margin < 0 && "text-critical")}>{money(margin)}</TD>
                    {can("operations.manage") && <TD><Button size="icon" variant="ghost" aria-label={`Edit ${j.name}`} onClick={() => setEditing(j)}><Pencil /></Button></TD>}
                  </TR>
                );
              })}
            </TBody>
          </Table>
        )}
      </Card>
      {editing && <JobDialog job={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function JobDialog({ job, onClose }: { job: Job | null; onClose: () => void }) {
  const { path } = useBiz();
  const customers = useCustomers().data?.data ?? [];
  const projects = useProjects().data?.data ?? [];
  const [v, setV] = useState({ code: job?.code ?? "", name: job?.name ?? "", customer_id: job?.customer_id ?? "", project_id: job?.project_id ?? "", status: job?.status ?? "open", quoted: job?.quoted_cents ? (job.quoted_cents / 100).toFixed(2) : "" });
  const body = { code: v.code, name: v.name, customer_id: orNull(v.customer_id), project_id: orNull(v.project_id), status: v.status, quoted_cents: v.quoted.trim() ? parseCents(v.quoted) : null };
  return (
    <FormDialog title={job ? `Edit ${job.name}` : "New job"} success={job ? "Job saved" : "Job created"} onClose={onClose}
      onSubmit={() => job
        ? fetchClient.PATCH("/api/v1/businesses/{businessID}/jobs/{id}", { params: { path: { ...path, id: job.id } }, body })
        : fetchClient.POST("/api/v1/businesses/{businessID}/jobs", { params: { path }, body })}>
      <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
        <Field label="Code" htmlFor="j-code"><Input id="j-code" required value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} /></Field>
        <Field label="Name" htmlFor="j-name"><Input id="j-name" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Customer" htmlFor="j-cust"><Select id="j-cust" value={v.customer_id} onChange={(e) => setV({ ...v, customer_id: e.target.value })}><option value="">None</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label="Project" htmlFor="j-proj"><Select id="j-proj" value={v.project_id} onChange={(e) => setV({ ...v, project_id: e.target.value })}><option value="">None</option>{projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        <Field label="Status" htmlFor="j-status"><Select id="j-status" value={v.status} onChange={(e) => setV({ ...v, status: e.target.value })}><option value="open">Open</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option></Select></Field>
        <Field label="Quoted amount" htmlFor="j-quote" hint="Excluding VAT"><Input id="j-quote" inputMode="decimal" value={v.quoted} onChange={(e) => setV({ ...v, quoted: e.target.value })} /></Field>
      </div>
    </FormDialog>
  );
}
