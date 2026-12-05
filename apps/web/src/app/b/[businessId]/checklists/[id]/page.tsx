"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Ban, Check, SkipForward } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { Comments } from "@/components/biz/comments";
import { BackLink, DetailList, Progress } from "@/components/biz/detail";
import { DocumentsCard } from "@/components/docs/documents-card";
import { FormDialog } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Textarea } from "@/components/ui/input";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

const subjectPath: Record<string, string> = { employee: "team", project: "work/projects", customer: "crm/customers", asset: "assets" };

export default function ChecklistRunPage() {
  const { id } = useParams<{ id: string }>();
  const { businessID, path } = useBiz();
  const b = `/b/${businessID}`;
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/workflow-runs/{id}", { params: { path: { ...path, id } } });
  const [step, setStep] = useState<{ s: Schemas["Step"]; skip: boolean } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const r = q.data;
  const active = r?.status === "active";
  return (
    <>
      <BackLink href={`${b}/checklists`}>Checklists</BackLink>
      <ErrorNote error={q.error} className="mb-4" />
      {q.isPending ? <Skeleton className="h-64" /> : r && (
        <>
          <PageHeader eyebrow={`${r.number} · ${r.category}`} title={r.name}
            description={<span className="flex flex-wrap items-center gap-2"><StatusBadge status={r.status} />
              {r.subject_id && r.subject_type && <>About <Link className="font-medium hover:underline" href={`${b}/${subjectPath[r.subject_type]}/${r.subject_id}`}>{r.subject_name}</Link></>}</span>}
            actions={active && r.can_manage && <Button variant="secondary" onClick={() => setCancelling(true)}><Ban /> Cancel checklist</Button>} />
          <div className="grid gap-6 xl:grid-cols-3">
            <div className="grid content-start gap-6 xl:col-span-2">
              <Card>
                <CardHeader>
                  <CardTitle>Steps</CardTitle>
                  <div className="flex w-48 items-center gap-2"><Progress bp={r.steps_total ? Math.round((r.steps_done / r.steps_total) * 10000) : 0} className="flex-1" /><span className="text-xs tabular">{r.steps_done}/{r.steps_total}</span></div>
                </CardHeader>
                <CardContent>
                  <ol className="grid gap-2">
                    {(r.steps ?? []).map((s, i) => {
                      const open = s.status === "pending";
                      return (
                        <li key={s.id} className={cn("flex items-start gap-3 rounded-lg border p-3", s.overdue && open && "border-critical-wash bg-critical-wash/30")}>
                          <span className={cn("grid size-6 shrink-0 place-items-center rounded-full text-xs font-semibold", s.status === "done" ? "bg-good text-white" : s.status === "skipped" ? "bg-muted text-muted-foreground" : "border")}>
                            {s.status === "done" ? <Check className="size-3.5" /> : i + 1}
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className={cn("text-sm font-medium", !open && "text-muted-foreground", s.status === "skipped" && "line-through")}>{s.title}</p>
                            {s.description && <p className="text-sm text-muted-foreground">{s.description}</p>}
                            <p className="mt-1 text-xs text-muted-foreground">
                              {s.assignee_name ?? "Unassigned"}
                              {s.due_date && <> · <span className={cn(s.overdue && open && "font-semibold text-critical")}>due {date(s.due_date)}</span></>}
                              {s.requires_evidence && open && <> · needs a note on what was done</>}
                              {s.completed_at && <> · {s.status} by {s.completed_by_name}, {date(s.completed_at)}</>}
                            </p>
                            {s.evidence && <p className="mt-1 rounded bg-muted/60 px-2 py-1 text-xs whitespace-pre-line">{s.evidence}</p>}
                          </div>
                          {open && active && s.can_complete && (
                            <div className="flex shrink-0 gap-1">
                              <Button size="sm" onClick={() => setStep({ s, skip: false })}><Check /> Done</Button>
                              {r.can_manage && <Button size="sm" variant="ghost" aria-label={`Skip ${s.title}`} onClick={() => setStep({ s, skip: true })}><SkipForward /></Button>}
                            </div>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </CardContent>
              </Card>
              <Comments entityType="workflow_run" entityId={id} />
            </div>
            <div className="grid content-start gap-6">
              <Card>
                <CardHeader><CardTitle>About this checklist</CardTitle></CardHeader>
                <CardContent>
                  <DetailList cols={1} items={[
                    ["Owner", r.owner_name],
                    ["Started", date(r.started_at)],
                    ["Due", r.due_date ? date(r.due_date) : null],
                    ["Completed", r.completed_at ? date(r.completed_at) : null],
                    ["Template", r.template_id && <Link className="hover:underline" href={`${b}/checklists/templates#${r.template_id}`}>View templates</Link>],
                  ]} />
                </CardContent>
              </Card>
              <DocumentsCard linkedType="workflow_run" linkedId={id} category="other" />
            </div>
          </div>
          {step && <StepDialog runId={id} step={step.s} skip={step.skip} onClose={() => setStep(null)} />}
          {cancelling && <CancelDialog runId={id} onClose={() => setCancelling(false)} />}
        </>
      )}
    </>
  );
}

function StepDialog({ runId, step, skip, onClose }: { runId: string; step: Schemas["Step"]; skip: boolean; onClose: () => void }) {
  const { path } = useBiz();
  const qc = useQueryClient();
  const [evidence, setEvidence] = useState("");
  const needs = skip || step.requires_evidence;
  return (
    <FormDialog title={skip ? `Skip: ${step.title}` : `Done: ${step.title}`} submitLabel={skip ? "Skip step" : "Mark done"} success={skip ? "Step skipped" : "Step done"} onClose={() => { qc.invalidateQueries(); onClose(); }} disabled={needs && !evidence.trim()}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/workflow-runs/{id}/steps/{stepID}/complete", { params: { path: { ...path, id: runId, stepID: step.id } }, body: { evidence: evidence || null, skip } })}>
      <Field label={skip ? "Why is it being skipped?" : step.requires_evidence ? "What was done" : "Note (optional)"} htmlFor="st-ev" hint={step.requires_evidence && !skip ? "This step needs a record of what was done, such as a reference or reading." : undefined}>
        <Textarea id="st-ev" rows={3} required={needs} value={evidence} onChange={(e) => setEvidence(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

function CancelDialog({ runId, onClose }: { runId: string; onClose: () => void }) {
  const { path } = useBiz();
  const [reason, setReason] = useState("");
  return (
    <FormDialog title="Cancel the checklist" description="Open steps stop. Completed steps keep their record." submitLabel="Cancel checklist" success="Checklist cancelled" onClose={onClose} disabled={!reason.trim()}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/workflow-runs/{id}/cancel", { params: { path: { ...path, id: runId } }, body: { reason } })}>
      <Field label="Reason" htmlFor="cx-why"><Textarea id="cx-why" rows={2} required value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </FormDialog>
  );
}
