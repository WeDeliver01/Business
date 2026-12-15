"use client";
import { Plus } from "lucide-react";
import { useState } from "react";
import { FundingAdminNav, providerTypeLabels } from "@/components/admin/funding";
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

type Provider = Schemas["Provider"];
type Dialog = { kind: "edit"; p?: Provider } | { kind: "verify" | "suspend" | "sharing"; p: Provider } | null;

const verificationTone = { verified: "good", unverified: "warning", suspended: "critical" } as const;

export default function ProvidersPage() {
  const q = $api.useQuery("get", "/api/v1/admin/funding/providers");
  const [dialog, setDialog] = useState<Dialog>(null);
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Funding providers"
        description="Banks, credit providers and funders. A provider must be verified against its regulatory registration before its opportunities can be published, and sharing needs a second administrator's approval."
        actions={<Button onClick={() => setDialog({ kind: "edit" })}><Plus /> Add provider</Button>} />
      <FundingAdminNav />
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <Skeleton className="m-6 h-64" /> : rows.length === 0 ? <Empty title="No providers yet" body="Add the institutions you are working with. Nothing is shown to businesses until a provider is verified and an opportunity published." /> : (
          <Table>
            <THead><TR><TH>Provider</TH><TH>Regulatory</TH><TH>Verification</TH><TH>Sharing</TH><TH numeric>Opportunities</TH><TH /></TR></THead>
            <TBody>{rows.map((p) => (
              <TR key={p.id}>
                <TD><p className="font-medium">{p.name}{!p.active && <span className="text-muted-foreground"> (inactive)</span>}</p><p className="text-xs text-muted-foreground">{providerTypeLabels[p.provider_type] ?? p.provider_type}{p.registration_number ? `, ${p.registration_number}` : ""}</p></TD>
                <TD>{p.regulatory_status ? <>{p.regulatory_status}<p className="text-xs text-muted-foreground">{p.regulatory_reference}</p></> : <span className="text-muted-foreground">Not recorded</span>}</TD>
                <TD><Badge tone={verificationTone[p.verification_status as keyof typeof verificationTone] ?? "neutral"}>{p.verification_status}</Badge>{p.verified_by && <p className="text-xs text-muted-foreground">{p.verified_by}, {date(p.verified_at)}</p>}</TD>
                <TD><Badge tone={p.sharing_status === "approved" ? "good" : p.sharing_status === "pending_approval" ? "warning" : "neutral"}>{p.sharing_status.replace("_", " ")}</Badge>
                  {p.sharing_requested_by && p.sharing_status === "pending_approval" && <p className="text-xs text-muted-foreground">Requested by {p.sharing_requested_by}</p>}
                  {p.sharing_approved_by && p.sharing_status === "approved" && <p className="text-xs text-muted-foreground">Approved by {p.sharing_approved_by}</p>}</TD>
                <TD numeric>{p.opportunities}</TD>
                <TD>
                  <div className="flex flex-wrap justify-end gap-1">
                    <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "edit", p })}>Edit</Button>
                    {p.verification_status !== "verified" && <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "verify", p })}>Verify</Button>}
                    {p.verification_status === "verified" && <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "suspend", p })}>Suspend</Button>}
                    {p.verification_status === "verified" && <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: "sharing", p })}>Sharing</Button>}
                  </div>
                </TD>
              </TR>
            ))}</TBody>
          </Table>
        )}
      </Card>
      {dialog?.kind === "edit" && <EditProvider p={dialog.p} onClose={() => setDialog(null)} />}
      {dialog?.kind === "verify" && <VerifyProvider p={dialog.p} onClose={() => setDialog(null)} />}
      {dialog?.kind === "suspend" && <SuspendProvider p={dialog.p} onClose={() => setDialog(null)} />}
      {dialog?.kind === "sharing" && <SharingProvider p={dialog.p} onClose={() => setDialog(null)} />}
    </>
  );
}

function EditProvider({ p, onClose }: { p?: Provider; onClose: () => void }) {
  const [f, setF] = useState({ name: p?.name ?? "", provider_type: p?.provider_type ?? "", registration_number: p?.registration_number ?? "",
    website: p?.website ?? "", integration_status: p?.integration_status ?? "none", notes: p?.notes ?? "", active: p?.active ?? true });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const body = { ...f, contact: p?.contact ?? {} };
  return (
    <FormDialog title={p ? `Edit ${p.name}` : "Add provider"} success={p ? "Provider updated" : "Provider added"} onClose={onClose}
      onSubmit={() => p ? fetchClient.PATCH("/api/v1/admin/funding/providers/{providerID}", { params: { path: { providerID: p.id } }, body })
        : fetchClient.POST("/api/v1/admin/funding/providers", { body })}>
      <Field label="Name" htmlFor="name"><Input id="name" value={f.name} onChange={set("name")} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Type" htmlFor="type"><Select id="type" value={f.provider_type} onChange={set("provider_type")}>
          <option value="">Choose</option>{Object.entries(providerTypeLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Company registration number" htmlFor="reg"><Input id="reg" value={f.registration_number} onChange={set("registration_number")} /></Field>
        <Field label="Website" htmlFor="web"><Input id="web" value={f.website} onChange={set("website")} placeholder="https://" /></Field>
        <Field label="Integration" htmlFor="int"><Select id="int" value={f.integration_status} onChange={set("integration_status")}>
          <option value="none">None</option><option value="document_sharing">Document sharing</option><option value="api">API</option><option value="embedded">Embedded</option></Select></Field>
      </div>
      <Field label="Notes" htmlFor="notes"><Textarea id="notes" rows={3} value={f.notes} onChange={set("notes")} /></Field>
      {p && <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Active</label>}
    </FormDialog>
  );
}

function VerifyProvider({ p, onClose }: { p: Provider; onClose: () => void }) {
  const [status, setStatus] = useState(p.regulatory_status ?? "");
  const [ref, setRef] = useState(p.regulatory_reference ?? "");
  return (
    <FormDialog title={`Verify ${p.name}`} description="Record what you checked: for example the NCR credit provider registration or the FSCA FSP licence, and its number. Your name is recorded against it."
      submitLabel="Mark verified" success="Provider verified" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/admin/funding/providers/{providerID}/verify", { params: { path: { providerID: p.id } }, body: { regulatory_status: status, regulatory_reference: ref } })}>
      <Field label="Regulatory status checked" htmlFor="rs"><Input id="rs" value={status} onChange={(e) => setStatus(e.target.value)} placeholder="NCR registered credit provider" /></Field>
      <Field label="Registration or licence number" htmlFor="rr"><Input id="rr" value={ref} onChange={(e) => setRef(e.target.value)} placeholder="NCRCP0000" /></Field>
    </FormDialog>
  );
}

function SuspendProvider({ p, onClose }: { p: Provider; onClose: () => void }) {
  const [reason, setReason] = useState("");
  return (
    <FormDialog title={`Suspend ${p.name}`} description="Sharing is disabled and its published opportunities go back to awaiting verification." submitLabel="Suspend" success="Provider suspended" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/admin/funding/providers/{providerID}/suspend", { params: { path: { providerID: p.id } }, body: { reason } })}>
      <Field label="Reason" htmlFor="reason"><Textarea id="reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </FormDialog>
  );
}

function SharingProvider({ p, onClose }: { p: Provider; onClose: () => void }) {
  const actions: { value: string; label: string }[] = p.sharing_status === "disabled" ? [{ value: "request", label: "Request approval to receive shared data" }]
    : p.sharing_status === "pending_approval" ? [{ value: "approve", label: "Approve (must be a different administrator)" }, { value: "disable", label: "Cancel the request" }]
    : [{ value: "disable", label: "Disable sharing" }];
  const [action, setAction] = useState(actions[0]?.value ?? "disable");
  return (
    <FormDialog title={`Data sharing with ${p.name}`} description="Even when approved, a business must authorise each disclosure, and sharing stays off until the third-party sharing feature is switched on."
      submitLabel="Confirm" success="Sharing updated" onClose={onClose}
      onSubmit={() => fetchClient.POST("/api/v1/admin/funding/providers/{providerID}/sharing", { params: { path: { providerID: p.id } }, body: { action } })}>
      <Field label="Action" htmlFor="action"><Select id="action" value={action} onChange={(e) => setAction(e.target.value)}>
        {actions.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}</Select></Field>
    </FormDialog>
  );
}
