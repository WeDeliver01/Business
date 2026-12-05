"use client";
import { Archive, CheckCircle2, Pencil, Phone, Plus, XCircle } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Comments } from "@/components/biz/comments";
import { ConvertDialog, InteractionDialog, LeadDialog, useStages } from "@/components/biz/crm";
import { BackLink, DetailList } from "@/components/biz/detail";
import { Timeline } from "@/components/biz/timeline";
import { TaskDialog, TaskList } from "@/components/biz/work";
import { DocumentsCard } from "@/components/docs/documents-card";
import { FormDialog } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/input";
import { $api, fetchClient } from "@/lib/api/client";
import { date, money, today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

export default function LeadPage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const can = useCan();
  const b = `/b/${businessID}`;
  const p = { ...path, id };
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/leads/{id}", { params: { path: p } });
  const timeline = $api.useQuery("get", "/api/v1/businesses/{businessID}/leads/{id}/timeline", { params: { path: p } });
  const tasks = $api.useQuery("get", "/api/v1/businesses/{businessID}/tasks", { params: { path, query: { lead_id: id, status: "all" } } });
  const stages = useStages().data?.data ?? [];
  const [dialog, setDialog] = useState<"" | "edit" | "log" | "task" | "convert" | "lost" | "archive">("");
  const l = q.data;
  const manage = can("crm.manage");
  const open = l?.outcome === "open" && !l?.archived_at;

  const move = async (stage_id: string) => {
    try {
      await fetchClient.POST("/api/v1/businesses/{businessID}/leads/{id}/stage", { params: { path: p }, body: { stage_id } });
      toast.success("Stage updated");
      q.refetch(); timeline.refetch();
    } catch (e) { applyApiError(e); }
  };

  return (
    <>
      <BackLink href={`${b}/crm/leads`}>Leads</BackLink>
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-64" /> : l && (
        <>
          <PageHeader eyebrow={l.number} title={l.contact_name}
            description={<>{l.company && <>{l.company} · </>}{l.outcome === "open" ? l.stage_name : <StatusBadge status={l.outcome} />}{l.archived_at && <Badge className="ml-2">archived</Badge>}</>}
            actions={manage && (
              <>
                <Button variant="secondary" onClick={() => setDialog("log")}><Phone /> Log interaction</Button>
                {open && <Button variant="secondary" onClick={() => setDialog("edit")}><Pencil /> Edit</Button>}
                {open && <Button onClick={() => setDialog("convert")}><CheckCircle2 /> Won: convert</Button>}
              </>
            )} />
          {l.customer_id && (
            <p className="mb-6 rounded-lg border border-good-wash bg-good-wash/60 px-4 py-3 text-sm">
              Converted {date(l.converted_at)} to <Link className="font-semibold underline" href={`${b}/crm/customers/${l.customer_id}`}>{l.customer_name}</Link>.
            </p>
          )}
          <div className="grid gap-6 xl:grid-cols-3">
            <div className="grid content-start gap-6 xl:col-span-2">
              <Card>
                <CardHeader><CardTitle>Next step</CardTitle></CardHeader>
                <CardContent>
                  {l.next_action ? (
                    <p className={cn("text-sm", l.next_action_date && l.next_action_date < today() && open && "font-semibold text-critical")}>
                      {l.next_action}{l.next_action_date && <> by {date(l.next_action_date)}</>}
                    </p>
                  ) : <p className="text-sm text-muted-foreground">No next step set. Leads without one tend to go cold.</p>}
                  {manage && open && (
                    <div className="mt-4 flex flex-wrap items-end gap-3 border-t pt-4">
                      <Field label="Stage" htmlFor="ld-stage">
                        <Select id="ld-stage" value={l.stage_id} onChange={(e) => move(e.target.value)} className="h-9 w-48">
                          {stages.filter((s) => s.is_active && s.outcome === "open").map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                        </Select>
                      </Field>
                      <Button variant="secondary" size="sm" onClick={() => setDialog("lost")}><XCircle /> Mark lost</Button>
                      <Button variant="ghost" size="sm" onClick={() => setDialog("archive")}><Archive /> Archive</Button>
                    </div>
                  )}
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle>Tasks</CardTitle>
                  <Button size="sm" variant="secondary" onClick={() => setDialog("task")}><Plus /> Task</Button>
                </CardHeader>
                <CardContent><TaskList tasks={tasks.data?.data ?? []} /></CardContent>
              </Card>
              <Card>
                <CardHeader><CardTitle>Timeline</CardTitle></CardHeader>
                <CardContent><Timeline items={timeline.data?.data ?? []} /></CardContent>
              </Card>
              <Comments entityType="lead" entityId={id} />
            </div>
            <div className="grid content-start gap-6">
              <Card>
                <CardHeader><CardTitle>Details</CardTitle></CardHeader>
                <CardContent>
                  <DetailList cols={1} items={[
                    ["Email", l.email && <a className="hover:underline" href={`mailto:${l.email}`}>{l.email}</a>],
                    ["Phone", l.phone && <a className="hover:underline" href={`tel:${l.phone}`}>{l.phone}</a>],
                    ["Estimated value", l.estimated_value_cents ? money(l.estimated_value_cents) : null],
                    ["Interested in", l.interest],
                    ["Source", l.source?.replace(/_/g, " ")],
                    ["Owner", l.owner_name],
                    ["Captured", date(l.created_at)],
                    ["Last contact", l.last_interaction_at ? date(l.last_interaction_at) : "Never"],
                    ...(l.lost_reason ? [["Lost because", l.lost_reason] as [string, string]] : []),
                    ["Notes", l.notes && <span className="whitespace-pre-line">{l.notes}</span>],
                  ]} />
                </CardContent>
              </Card>
              <DocumentsCard linkedType="lead" linkedId={id} category="quote" />
            </div>
          </div>
          {dialog === "edit" && <LeadDialog lead={l} onClose={() => setDialog("")} />}
          {dialog === "log" && <InteractionDialog leadId={id} onClose={() => setDialog("")} />}
          {dialog === "task" && <TaskDialog leadId={id} navigate={false} onClose={() => setDialog("")} />}
          {dialog === "convert" && <ConvertDialog lead={l} onClose={() => setDialog("")} />}
          {dialog === "lost" && <LostDialog leadId={id} stages={stages.filter((s) => s.is_active && s.outcome === "lost")} onClose={() => setDialog("")} />}
          {dialog === "archive" && <ArchiveDialog leadId={id} onClose={() => setDialog("")} />}
        </>
      )}
    </>
  );
}

function LostDialog({ leadId, stages, onClose }: { leadId: string; stages: { id: string; name: string }[]; onClose: () => void }) {
  const { path } = useBiz();
  const [reason, setReason] = useState("");
  const [stage, setStage] = useState(stages[0]?.id ?? "");
  return (
    <FormDialog title="Mark the lead lost" submitLabel="Mark lost" success="Lead marked lost" onClose={onClose} disabled={!stage}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/leads/{id}/stage", { params: { path: { ...path, id: leadId } }, body: { stage_id: stage, lost_reason: reason } })}>
      {stages.length > 1 && <Field label="Stage" htmlFor="lost-stage"><Select id="lost-stage" value={stage} onChange={(e) => setStage(e.target.value)}>{stages.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>}
      <Field label="Why was it lost?" htmlFor="lost-why" hint="Price, timing, went with a competitor. This feeds the win/loss report."><Input id="lost-why" required value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </FormDialog>
  );
}

function ArchiveDialog({ leadId, onClose }: { leadId: string; onClose: () => void }) {
  const { path } = useBiz();
  const [reason, setReason] = useState("");
  return (
    <FormDialog title="Archive the lead" description="Archived leads leave the pipeline but keep their history." submitLabel="Archive" success="Lead archived" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/leads/{id}/archive", { params: { path: { ...path, id: leadId } }, body: { reason: reason || null } })}>
      <Field label="Reason" htmlFor="arch-why"><Input id="arch-why" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Duplicate, spam, not a fit" /></Field>
    </FormDialog>
  );
}
