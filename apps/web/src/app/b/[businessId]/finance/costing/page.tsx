"use client";
import { FolderKanban, Pencil, Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { BudgetBar } from "@/components/data/budget-bar";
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
import { date, money, parseCents, pct } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useCustomers } from "@/lib/hooks/lookups";
import { useFilters } from "@/lib/hooks/search-params";
import { cn } from "@/lib/utils";

type Project = Schemas["Project"];

export default function ProjectsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const { values, set, query } = useFilters(["status"] as const);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/projects", { params: { path, query } });
  const [editing, setEditing] = useState<Project | "new" | null>(null);
  const rows = q.data?.data ?? [];
  const b = `/b/${businessID}`;
  return (
    <>
      <PageHeader title="Operations" description="Projects collect revenue and costs tagged to them on any document line, so their margin comes straight from the ledger."
        actions={can("operations.manage") && <Button onClick={() => setEditing("new")}><Plus /> New project</Button>} />
      <OperationsNav />
      <FilterBar>
        <FilterSelect label="Status" value={values.status} onChange={(status) => set({ status })}
          options={[{ value: "", label: "Any status" }, { value: "active", label: "Active" }, { value: "completed", label: "Completed" }, { value: "cancelled", label: "Cancelled" }]} />
        <Link href={`${b}/finance/reports/profitability?dimension=project`} className="pb-2 text-sm font-semibold hover:underline">Profitability by project</Link>
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-60" /></div> : rows.length === 0 ? <Empty icon={FolderKanban} title="No projects" body="Create a project, then tag invoice and bill lines to it." /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>Project</TH><TH>Customer</TH><TH>Status</TH><TH numeric>Revenue</TH><TH numeric>Cost</TH><TH numeric>Margin</TH>{can("operations.manage") && <TH className="w-px"><span className="sr-only">Edit</span></TH>}</TR></THead>
            <TBody>
              {rows.map((p) => {
                const margin = p.revenue_cents - p.cost_cents;
                return (
                  <TR key={p.id}>
                    <TD>
                      <Link href={`${b}/finance/transactions?project_id=${p.id}`} className="font-medium hover:underline">{p.name}</Link>
                      <span className="block text-xs text-muted-foreground"><span className="tabular">{p.code}</span>{p.start_date && ` · ${date(p.start_date)}${p.end_date ? ` to ${date(p.end_date)}` : ""}`}</span>
                    </TD>
                    <TD className="text-muted-foreground">{p.customer_name ?? "-"}</TD>
                    <TD><StatusBadge status={p.status} /></TD>
                    <TD numeric><Link className="hover:underline" href={`${b}/finance/transactions?project_id=${p.id}&type=revenue`}><BudgetBar actual={p.revenue_cents} budget={p.budget_revenue_cents} label="Revenue" /></Link></TD>
                    <TD numeric><Link className="hover:underline" href={`${b}/finance/transactions?project_id=${p.id}&type=expense`}><BudgetBar actual={p.cost_cents} budget={p.budget_cost_cents} label="Cost" /></Link></TD>
                    <TD numeric className={cn("font-semibold", margin < 0 && "text-critical")}>
                      {money(margin)}
                      {p.revenue_cents > 0 && <span className="block text-xs font-normal text-muted-foreground">{pct(Math.round((margin * 10000) / p.revenue_cents))}</span>}
                    </TD>
                    {can("operations.manage") && <TD><Button size="icon" variant="ghost" aria-label={`Edit ${p.name}`} onClick={() => setEditing(p)}><Pencil /></Button></TD>}
                  </TR>
                );
              })}
            </TBody>
          </Table>
        )}
      </Card>
      {editing && <ProjectDialog project={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

const cents = (s: string) => (s.trim() ? parseCents(s) : null);
const amount = (c: number | null | undefined) => (c ? (c / 100).toFixed(2) : "");

function ProjectDialog({ project, onClose }: { project: Project | null; onClose: () => void }) {
  const { path } = useBiz();
  const customers = useCustomers().data?.data ?? [];
  const [v, setV] = useState({
    code: project?.code ?? "", name: project?.name ?? "", customer_id: project?.customer_id ?? "", status: project?.status ?? "active",
    start_date: project?.start_date ?? "", end_date: project?.end_date ?? "", budget_revenue: amount(project?.budget_revenue_cents), budget_cost: amount(project?.budget_cost_cents),
  });
  const body = {
    code: v.code, name: v.name, customer_id: orNull(v.customer_id), status: v.status, start_date: orNull(v.start_date), end_date: orNull(v.end_date),
    budget_revenue_cents: cents(v.budget_revenue), budget_cost_cents: cents(v.budget_cost),
  };
  return (
    <FormDialog title={project ? `Edit ${project.name}` : "New project"} success={project ? "Project saved" : "Project created"} onClose={onClose}
      onSubmit={() => project
        ? fetchClient.PATCH("/api/v1/businesses/{businessID}/projects/{id}", { params: { path: { ...path, id: project.id } }, body })
        : fetchClient.POST("/api/v1/businesses/{businessID}/projects", { params: { path }, body })}>
      <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
        <Field label="Code" htmlFor="p-code"><Input id="p-code" required value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} /></Field>
        <Field label="Name" htmlFor="p-name"><Input id="p-name" required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Customer" htmlFor="p-cust">
          <Select id="p-cust" value={v.customer_id} onChange={(e) => setV({ ...v, customer_id: e.target.value })}>
            <option value="">Internal</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label="Status" htmlFor="p-status">
          <Select id="p-status" value={v.status} onChange={(e) => setV({ ...v, status: e.target.value })}><option value="active">Active</option><option value="completed">Completed</option><option value="cancelled">Cancelled</option></Select>
        </Field>
        <Field label="Starts" htmlFor="p-start"><Input id="p-start" type="date" value={v.start_date} onChange={(e) => setV({ ...v, start_date: e.target.value })} /></Field>
        <Field label="Ends" htmlFor="p-end"><Input id="p-end" type="date" value={v.end_date} onChange={(e) => setV({ ...v, end_date: e.target.value })} /></Field>
        <Field label="Revenue budget" htmlFor="p-br" hint="Excluding VAT"><Input id="p-br" inputMode="decimal" value={v.budget_revenue} onChange={(e) => setV({ ...v, budget_revenue: e.target.value })} /></Field>
        <Field label="Cost budget" htmlFor="p-bc" hint="Excluding VAT"><Input id="p-bc" inputMode="decimal" value={v.budget_cost} onChange={(e) => setV({ ...v, budget_cost: e.target.value })} /></Field>
      </div>
    </FormDialog>
  );
}
