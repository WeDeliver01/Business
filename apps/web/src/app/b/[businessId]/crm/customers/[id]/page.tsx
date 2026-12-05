"use client";
import { ArrowRight, Pencil, Phone, Plus, UserPlus } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Comments } from "@/components/biz/comments";
import { InteractionDialog, leadLine } from "@/components/biz/crm";
import { PersonDialog, RelationshipDialog } from "@/components/biz/customer";
import { BackLink, CountTile, DetailList, Progress } from "@/components/biz/detail";
import { Timeline } from "@/components/biz/timeline";
import { TaskDialog, TaskList } from "@/components/biz/work";
import { DocumentsCard } from "@/components/docs/documents-card";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { $api, type Schemas } from "@/lib/api/client";
import { date, money } from "@/lib/format";
import { useBiz, useCan } from "@/lib/hooks/business";

/**
 * The Business view of a customer: relationship, people, conversations, work and pipeline.
 * Invoices, payments and balances are on the Finance view of the same customer record.
 */
export default function CustomerProfilePage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const can = useCan();
  const b = `/b/${businessID}`;
  const p = { ...path, id };
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/customers/{id}/relationship", { params: { path: p } });
  const timeline = $api.useQuery("get", "/api/v1/businesses/{businessID}/customers/{id}/timeline", { params: { path: p } });
  const tasks = $api.useQuery("get", "/api/v1/businesses/{businessID}/tasks", { params: { path, query: { customer_id: id, view: "all" } } });
  const projects = $api.useQuery("get", "/api/v1/businesses/{businessID}/work/projects", { params: { path, query: { customer_id: id, status: "all" } } });
  const leads = $api.useQuery("get", "/api/v1/businesses/{businessID}/leads", { params: { path, query: { customer_id: id, status: "all" } } }, { enabled: can("crm.view") });
  const [dialog, setDialog] = useState<"" | "edit" | "log" | "task" | "person">("");
  const [editing, setEditing] = useState<Schemas["Contact"] | null>(null);
  const r = q.data;
  const manage = can("crm.manage");

  return (
    <>
      <BackLink href={`${b}/crm/customers`}>Customers</BackLink>
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-64" /> : r && (
        <>
          <PageHeader eyebrow="Customer" title={r.name}
            description={<>Customer since {date(r.customer_since)}{r.owner_name ? <> · looked after by {r.owner_name}</> : <> · nobody assigned</>}{!r.is_active && <Badge className="ml-2">archived</Badge>}</>}
            actions={
              <>
                {can("sales.view") && <Button asChild variant="secondary"><Link href={`${b}/finance/invoices/customers/${id}`}>Finance view <ArrowRight /></Link></Button>}
                {manage && <Button variant="secondary" onClick={() => setDialog("edit")}><Pencil /> Edit</Button>}
                {manage && <Button onClick={() => setDialog("log")}><Phone /> Log interaction</Button>}
              </>
            } />
          {(r.tags ?? []).length > 0 && <div className="-mt-3 mb-6 flex flex-wrap gap-1.5">{(r.tags ?? []).map((t) => <Link key={t} href={`${b}/crm/customers?tag=${encodeURIComponent(t)}`}><Badge>{t}</Badge></Link>)}</div>}

          <div className="mb-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <CountTile label="Open tasks" value={r.open_tasks} href={`${b}/work/tasks?customer_id=${id}&view=all`} tone={r.overdue_tasks > 0 ? "critical" : "neutral"} hint={r.overdue_tasks > 0 ? `${r.overdue_tasks} overdue` : undefined} />
            <CountTile label="Active projects" value={r.active_projects} href={`${b}/work/projects?customer_id=${id}`} />
            <CountTile label="Open leads" value={r.open_leads} href={`${b}/crm/leads?customer_id=${id}`} />
            <CountTile label="Interactions, 90 days" value={r.interactions_90d} hint={r.last_interaction_at ? `last ${date(r.last_interaction_at)}` : "never contacted"} tone={r.interactions_90d === 0 ? "attention" : "neutral"} />
            {r.commercial ? (
              <CountTile label="Owes you" value={money(r.commercial.outstanding_cents, { whole: true })} href={`${b}/finance/invoices?customer_id=${id}&status=open`}
                tone={r.commercial.overdue_cents > 0 ? "critical" : "neutral"} hint={r.commercial.overdue_cents > 0 ? `${money(r.commercial.overdue_cents, { whole: true })} overdue` : "nothing overdue"} />
            ) : <CountTile label="Contact people" value={(r.contacts ?? []).length} />}
          </div>

          <div className="grid gap-6 xl:grid-cols-3">
            <div className="grid content-start gap-6 xl:col-span-2">
              <Card>
                <CardHeader>
                  <div><CardTitle>Work for this customer</CardTitle><CardDescription>Tasks linked to the customer</CardDescription></div>
                  <Button size="sm" variant="secondary" onClick={() => setDialog("task")}><Plus /> Task</Button>
                </CardHeader>
                <CardContent><TaskList tasks={(tasks.data?.data ?? []).filter((t) => t.status !== "cancelled").slice(0, 12)} /></CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <div><CardTitle>Projects</CardTitle><CardDescription>Progress here; budgets and profitability are in Finance</CardDescription></div>
                  <Link className="text-sm font-semibold hover:underline" href={`${b}/work/projects?customer_id=${id}`}>All</Link>
                </CardHeader>
                <CardContent>
                  {(projects.data?.data ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No projects for this customer.</p> : (
                    <ul className="grid gap-3">
                      {(projects.data?.data ?? []).map((pr) => (
                        <li key={pr.id}>
                          <Link href={`${b}/work/projects/${pr.id}`} className="-mx-2 block rounded-md px-2 py-1.5 hover:bg-muted/60">
                            <div className="flex items-center justify-between gap-3 text-sm">
                              <span className="font-medium">{pr.code} {pr.name}</span>
                              <span className="flex items-center gap-2"><StatusBadge status={pr.health} /><StatusBadge status={pr.status} /></span>
                            </div>
                            {pr.progress_bp != null && <Progress bp={pr.progress_bp} className="mt-2" />}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
              {can("crm.view") && (
                <Card>
                  <CardHeader><div><CardTitle>Sales pipeline</CardTitle><CardDescription>Leads and opportunities with this customer</CardDescription></div></CardHeader>
                  <CardContent>
                    {(leads.data?.data ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No leads linked to this customer.</p> : (
                      <ul className="grid gap-1">
                        {(leads.data?.data ?? []).map((l) => (
                          <li key={l.id}>
                            <Link href={`${b}/crm/leads/${l.id}`} className="-mx-2 flex items-center justify-between gap-3 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60">
                              <span className="min-w-0 truncate"><span className="font-medium">{l.number}</span> {l.interest ?? l.contact_name} <span className="text-muted-foreground">{leadLine(l)}</span></span>
                              {l.outcome === "open" ? <Badge>{l.stage_name}</Badge> : <StatusBadge status={l.outcome} />}
                            </Link>
                          </li>
                        ))}
                      </ul>
                    )}
                  </CardContent>
                </Card>
              )}
              <Card>
                <CardHeader><div><CardTitle>Timeline</CardTitle><CardDescription>Conversations, work and, where you may see them, invoices and payments</CardDescription></div></CardHeader>
                <CardContent><Timeline items={timeline.data?.data ?? []} /></CardContent>
              </Card>
              <Comments entityType="customer" entityId={id} />
            </div>

            <div className="grid content-start gap-6">
              <Card>
                <CardHeader>
                  <CardTitle>People</CardTitle>
                  {manage && <Button size="sm" variant="ghost" onClick={() => setDialog("person")}><UserPlus /> Add</Button>}
                </CardHeader>
                <CardContent>
                  {(r.contacts ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No contact people recorded.</p> : (
                    <ul className="grid gap-3">
                      {(r.contacts ?? []).map((c) => (
                        <li key={c.id} className="text-sm">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium">{c.name}{c.is_primary && <Badge className="ml-2">primary</Badge>}</span>
                            {manage && <button type="button" className="text-xs text-muted-foreground hover:underline" onClick={() => setEditing(c)}>Edit</button>}
                          </div>
                          {c.role && <p className="text-muted-foreground">{c.role}</p>}
                          <p className="text-muted-foreground">
                            {c.email && <a className="hover:underline" href={`mailto:${c.email}`}>{c.email}</a>}{c.email && c.phone && " · "}
                            {c.phone && <a className="hover:underline" href={`tel:${c.phone}`}>{c.phone}</a>}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle>Details</CardTitle></CardHeader>
                <CardContent>
                  <DetailList cols={1} items={[
                    ["Email", r.email && <a className="hover:underline" href={`mailto:${r.email}`}>{r.email}</a>],
                    ["Phone", r.phone],
                    ["Site address", r.delivery_address && <span className="whitespace-pre-line">{r.delivery_address}</span>],
                    ["Source", r.source?.replace(/_/g, " ")],
                    ["Notes", r.notes && <span className="whitespace-pre-line">{r.notes}</span>],
                  ]} />
                </CardContent>
              </Card>
              {r.commercial && (
                <Card>
                  <CardHeader>
                    <div><CardTitle>Commercial summary</CardTitle><CardDescription>From the books</CardDescription></div>
                    <Link className="text-sm font-semibold hover:underline" href={`${b}/finance/invoices/customers/${id}`}>Finance</Link>
                  </CardHeader>
                  <CardContent>
                    <DetailList cols={1} items={[
                      ["Invoiced, last 12 months", money(r.commercial.invoiced_12m_cents)],
                      ["Received, last 12 months", money(r.commercial.received_12m_cents)],
                      ["Invoices issued", String(r.commercial.invoice_count)],
                      ["Last invoice", r.commercial.last_invoice_date ? date(r.commercial.last_invoice_date) : "None"],
                      ["Payment terms", `${r.payment_terms_days} days`],
                    ]} />
                  </CardContent>
                </Card>
              )}
              <DocumentsCard linkedType="customer" linkedId={id} category="contract" />
            </div>
          </div>
          {dialog === "edit" && <RelationshipDialog rel={r} onClose={() => setDialog("")} />}
          {dialog === "log" && <InteractionDialog customerId={id} onClose={() => setDialog("")} />}
          {dialog === "task" && <TaskDialog customerId={id} navigate={false} onClose={() => setDialog("")} />}
          {dialog === "person" && <PersonDialog customerId={id} onClose={() => setDialog("")} />}
          {editing && <PersonDialog customerId={id} contact={editing} onClose={() => setEditing(null)} />}
        </>
      )}
    </>
  );
}
