"use client";
import { ArrowLeft, Info } from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { statusOptions } from "@/components/admin/funding";
import { FormDialog } from "@/components/forms/form-dialog";
import { fundingTypeLabels, interestTone, purposeLabels, timeframeLabels } from "@/components/funding/labels";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Select, Textarea } from "@/components/ui/input";
import { $api, fetchClient } from "@/lib/api/client";
import { date, money, pct } from "@/lib/format";

export default function AdminInterestPage() {
  const { id } = useParams<{ id: string }>();
  const q = $api.useQuery("get", "/api/v1/admin/funding/interests/{interestID}", { params: { path: { interestID: id } } });
  const [dialog, setDialog] = useState(false);
  const i = q.data;
  return (
    <>
      <Link href="/admin/funding" className="mb-4 inline-flex items-center gap-1 text-sm font-medium text-muted-foreground hover:text-foreground"><ArrowLeft className="size-4" /> Funding</Link>
      {q.error ? <ErrorNote error={q.error} /> : !i ? <Skeleton className="h-96" /> : (
        <>
          <PageHeader eyebrow={i.reference} title={i.business_name}
            description={`${money(i.requested_amount_cents, { whole: true })} ${(fundingTypeLabels[i.funding_type] ?? i.funding_type).toLowerCase()} for ${(purposeLabels[i.funding_purpose] ?? i.funding_purpose).toLowerCase()}`}
            actions={i.status !== "withdrawn" && <Button onClick={() => setDialog(true)}>Update status</Button>} />
          <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
            <div className="grid content-start gap-6">
              <Card>
                <CardHeader><div><CardTitle className="flex items-center gap-2">Interest <Badge tone={interestTone[i.status] ?? "neutral"}>{i.status_label}</Badge></CardTitle>
                  <CardDescription>Registered {date(i.created_at)} by {i.submitted_by}</CardDescription></div></CardHeader>
                <CardContent>
                  <dl className="grid gap-4 sm:grid-cols-3">
                    <Fact label="Timeframe">{timeframeLabels[i.desired_timeframe] ?? i.desired_timeframe}</Fact>
                    <Fact label="Term">{i.preferred_term_months ? `${i.preferred_term_months} months` : "Not given"}</Fact>
                    <Fact label="Industry">{i.industry || "Not set"}</Fact>
                    <Fact label="Contact">{i.contact_name}</Fact>
                    <Fact label="Email"><a className="hover:underline" href={`mailto:${i.contact_email}`}>{i.contact_email}</a></Fact>
                    <Fact label="Phone">{i.contact_phone || "Not given"}</Fact>
                  </dl>
                  {i.additional_information && <p className="mt-4 whitespace-pre-wrap rounded-lg bg-muted/50 p-3 text-sm">{i.additional_information}</p>}
                </CardContent>
              </Card>
              <Card>
                <CardHeader><div><CardTitle>Financial summary</CardTitle>
                  <CardDescription>{i.summary ? `Taken ${date(i.summary.taken_at)} with the business's permission. Your reading is logged and visible to the business.` : i.summary_note || "The business has not allowed the funding team to review a summary."}</CardDescription></div></CardHeader>
                {i.summary && (
                  <CardContent className="grid gap-4">
                    <div className="flex flex-wrap items-baseline gap-3">
                      <p className="tabular text-3xl font-semibold">{i.summary.score ?? "No score"}</p>
                      <Badge>{i.summary.classification_label}</Badge>
                      <p className="text-sm text-muted-foreground">Coverage {i.summary.coverage}%, model v{i.summary.model_version}</p>
                    </div>
                    <ul className="grid gap-2 text-sm">
                      {(i.summary.categories ?? []).map((c) => <li key={c.key}><span className="font-medium">{c.label}: {c.score ?? "not enough data"}</span><span className="text-muted-foreground"> · {c.evidence}</span></li>)}
                    </ul>
                    <p className="text-sm"><span className="font-medium">Readiness:</span> {i.summary.readiness.complete} of {i.summary.readiness.total}. {i.summary.readiness.summary}</p>
                    <p className="text-sm text-muted-foreground">{i.summary.data_quality.active_months} months with records; bank lines reconciled, 90 days: {i.summary.data_quality.reconciled_90_days_bp === null ? "none imported" : pct(i.summary.data_quality.reconciled_90_days_bp)}.</p>
                    <p className="flex gap-2 text-xs text-muted-foreground"><Info className="mt-0.5 size-3.5 shrink-0" />{i.summary.disclaimer}</p>
                  </CardContent>
                )}
              </Card>
            </div>
            <Card className="content-start">
              <CardHeader><div><CardTitle>History</CardTitle></div></CardHeader>
              <CardContent>
                <ol className="grid gap-3 border-l pl-4">
                  {(i.events ?? []).slice().reverse().map((e, n) => (
                    <li key={n} className="text-sm">
                      <p className="font-medium">{e.status_label}</p>
                      <p className="text-xs text-muted-foreground">{date(e.created_at)}{e.actor_name ? ` · ${e.actor_name}` : ""}</p>
                      {e.note && <p className="mt-0.5 text-muted-foreground">{e.note}</p>}
                    </li>
                  ))}
                </ol>
              </CardContent>
            </Card>
          </div>
          {dialog && <StatusDialog id={i.id} current={i.status} onClose={() => setDialog(false)} />}
        </>
      )}
    </>
  );
}

function StatusDialog({ id, current, onClose }: { id: string; current: string; onClose: () => void }) {
  const [status, setStatus] = useState(current);
  const [note, setNote] = useState("");
  return (
    <FormDialog title="Update status" description="The person who registered the interest is told in the app and by email. The note is shown to them." success="Status updated" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/admin/funding/interests/{interestID}/status", { params: { path: { interestID: id } }, body: { status, note } })}>
      <Field label="Status" htmlFor="status">
        <Select id="status" value={status} onChange={(e) => setStatus(e.target.value)}>
          {statusOptions.filter((o) => o.value && o.value !== "open" && o.value !== "withdrawn").map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </Select>
      </Field>
      <Field label={status === "awaiting_information" ? "What information is needed" : "Note (optional)"} htmlFor="note">
        <Textarea id="note" rows={4} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </FormDialog>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><dt className="label-caps text-[11px] text-muted-foreground">{label}</dt><dd className="mt-1 text-sm font-medium">{children}</dd></div>;
}
