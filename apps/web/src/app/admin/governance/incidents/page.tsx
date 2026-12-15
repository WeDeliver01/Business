"use client";
import { Plus } from "lucide-react";
import { useState } from "react";
import { GovernanceNav } from "@/components/admin/funding";
import { FormDialog } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date } from "@/lib/format";

type Incident = Schemas["Incident"];
const sevTone = { low: "neutral", medium: "warning", high: "critical", critical: "critical" } as const;

/** datetime-local values are local time without a zone; the API wants RFC 3339. */
const toISO = (v: string) => (v ? new Date(v).toISOString() : null);
const toLocal = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};

export default function IncidentsPage() {
  const q = $api.useQuery("get", "/api/v1/admin/governance/incidents");
  const [edit, setEdit] = useState<{ i?: Incident } | null>(null);
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Security incidents"
        description="Record every suspected compromise. Where personal information may have been accessed by an unauthorised person, POPIA section 22 requires notifying the Information Regulator and the people affected as soon as reasonably possible."
        actions={<Button onClick={() => setEdit({})}><Plus /> Record incident</Button>} />
      <GovernanceNav />
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <Skeleton className="m-6 h-64" /> : rows.length === 0 ? <Empty title="No incidents recorded" /> : (
          <Table>
            <THead><TR><TH>Reference</TH><TH>Incident</TH><TH>Severity</TH><TH>Status</TH><TH>Detected</TH><TH>Notifications</TH><TH /></TR></THead>
            <TBody>{rows.map((i) => (
              <TR key={i.id}>
                <TD className="font-mono">{i.reference}</TD>
                <TD><p className="font-medium">{i.title}</p><p className="text-xs text-muted-foreground">{i.affected_businesses} businesses affected{i.personal_information ? ", personal information involved" : ""}</p></TD>
                <TD><Badge tone={sevTone[i.severity as keyof typeof sevTone] ?? "neutral"}>{i.severity}</Badge></TD>
                <TD>{i.status}</TD>
                <TD>{date(i.detected_at)}</TD>
                <TD>{i.notification_due ? <Badge tone="critical">Notification outstanding</Badge> : i.personal_information ? <span className="text-sm">Regulator {date(i.regulator_notified_at)}, people {date(i.subjects_notified_at)}</span> : <span className="text-muted-foreground">Not required</span>}</TD>
                <TD><Button size="sm" variant="ghost" onClick={() => setEdit({ i })}>Update</Button></TD>
              </TR>
            ))}</TBody>
          </Table>
        )}
      </Card>
      {edit && <IncidentDialog i={edit.i} onClose={() => setEdit(null)} />}
    </>
  );
}

function IncidentDialog({ i, onClose }: { i?: Incident; onClose: () => void }) {
  const [f, setF] = useState({
    title: i?.title ?? "", description: i?.description ?? "", severity: i?.severity ?? "medium", status: i?.status ?? "open",
    detected_at: toLocal(i?.detected_at ?? new Date().toISOString()), contained_at: toLocal(i?.contained_at), resolved_at: toLocal(i?.resolved_at),
    regulator_notified_at: toLocal(i?.regulator_notified_at), subjects_notified_at: toLocal(i?.subjects_notified_at),
    personal_information: i?.personal_information ?? false, affected_businesses: String(i?.affected_businesses ?? 0), actions: i?.actions ?? "",
  });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const body = {
    title: f.title, description: f.description, severity: f.severity, status: f.status, detected_at: toISO(f.detected_at) ?? "",
    contained_at: toISO(f.contained_at), resolved_at: toISO(f.resolved_at), regulator_notified_at: toISO(f.regulator_notified_at),
    subjects_notified_at: toISO(f.subjects_notified_at), personal_information: f.personal_information, affected_businesses: Number(f.affected_businesses) || 0, actions: f.actions,
  };
  return (
    <FormDialog wide title={i ? `Update ${i.reference}` : "Record incident"} success="Incident saved" onClose={onClose}
      onSubmit={() => i ? fetchClient.PATCH("/api/v1/admin/governance/incidents/{incidentID}", { params: { path: { incidentID: i.id } }, body })
        : fetchClient.POST("/api/v1/admin/governance/incidents", { body })}>
      <Field label="Title" htmlFor="title"><Input id="title" value={f.title} onChange={set("title")} /></Field>
      <Field label="What happened" htmlFor="desc"><Textarea id="desc" rows={3} value={f.description} onChange={set("description")} /></Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Severity" htmlFor="sev"><Select id="sev" value={f.severity} onChange={set("severity")}>{["low", "medium", "high", "critical"].map((s) => <option key={s} value={s}>{s}</option>)}</Select></Field>
        <Field label="Status" htmlFor="st"><Select id="st" value={f.status} onChange={set("status")}>{["open", "contained", "resolved", "closed"].map((s) => <option key={s} value={s}>{s}</option>)}</Select></Field>
        <Field label="Businesses affected" htmlFor="aff"><Input id="aff" inputMode="numeric" value={f.affected_businesses} onChange={set("affected_businesses")} /></Field>
        <Field label="Detected" htmlFor="det"><Input id="det" type="datetime-local" value={f.detected_at} onChange={set("detected_at")} /></Field>
        <Field label="Contained" htmlFor="con"><Input id="con" type="datetime-local" value={f.contained_at} onChange={set("contained_at")} /></Field>
        <Field label="Resolved" htmlFor="res"><Input id="res" type="datetime-local" value={f.resolved_at} onChange={set("resolved_at")} /></Field>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={f.personal_information} onChange={(e) => setF({ ...f, personal_information: e.target.checked })} /> Personal information may have been accessed or acquired</label>
      {f.personal_information && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Information Regulator notified" htmlFor="reg"><Input id="reg" type="datetime-local" value={f.regulator_notified_at} onChange={set("regulator_notified_at")} /></Field>
          <Field label="People affected notified" htmlFor="sub"><Input id="sub" type="datetime-local" value={f.subjects_notified_at} onChange={set("subjects_notified_at")} /></Field>
        </div>
      )}
      <Field label="Actions taken" htmlFor="act"><Textarea id="act" rows={3} value={f.actions} onChange={set("actions")} /></Field>
    </FormDialog>
  );
}
