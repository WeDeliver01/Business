"use client";
import { useState } from "react";
import { GovernanceNav } from "@/components/admin/funding";
import { FormDialog } from "@/components/forms/form-dialog";
import { basisLabels } from "@/components/privacy/purposes";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";

export default function PurposesPage() {
  const purposes = $api.useQuery("get", "/api/v1/admin/governance/purposes");
  const retention = $api.useQuery("get", "/api/v1/admin/governance/retention");
  const [purpose, setPurpose] = useState<Schemas["Purpose"] | null>(null);
  const [rule, setRule] = useState<Schemas["RetentionRule"] | null>(null);
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Purposes and retention" description="Why personal information is processed, on what lawful basis, and how long each kind is kept. Codes and scopes are fixed; wording and basis notes can be edited." />
      <GovernanceNav />
      <ErrorNote error={purposes.error ?? retention.error} className="mb-4" />
      <div className="grid gap-6">
        <Card>
          <CardHeader><div><CardTitle>Processing purposes</CardTitle></div></CardHeader>
          {!purposes.data ? <Skeleton className="m-6 h-48" /> : (
            <Table>
              <THead><TR><TH>Purpose</TH><TH>Basis</TH><TH>Scope</TH><TH>State</TH><TH /></TR></THead>
              <TBody>{(purposes.data.data ?? []).map((p) => (
                <TR key={p.id}>
                  <TD><p className="font-medium">{p.name}</p><p className="font-mono text-xs text-muted-foreground">{p.code}</p></TD>
                  <TD>{basisLabels[p.lawful_basis] ?? p.lawful_basis}{p.optional && <p className="text-xs text-muted-foreground">Optional</p>}</TD>
                  <TD>{p.scope}</TD>
                  <TD>{p.active ? <Badge tone="good">Active</Badge> : <Badge>Inactive</Badge>}</TD>
                  <TD><Button size="sm" variant="ghost" onClick={() => setPurpose(p)}>Edit</Button></TD>
                </TR>
              ))}</TBody>
            </Table>
          )}
        </Card>
        <Card>
          <CardHeader><div><CardTitle>Retention schedule</CardTitle><CardDescription>Shown to businesses under Settings, Privacy and data.</CardDescription></div></CardHeader>
          {!retention.data ? <Skeleton className="m-6 h-48" /> : (
            <CardContent>
              <Table>
                <THead><TR><TH>Information</TH><TH>Kept for</TH><TH>Basis</TH><TH>At the end</TH><TH /></TR></THead>
                <TBody>{(retention.data.data ?? []).map((r) => (
                  <TR key={r.id}><TD className="font-medium">{r.category}</TD><TD>{r.retention}</TD><TD>{r.basis}</TD><TD>{r.end_of_period}</TD>
                    <TD><Button size="sm" variant="ghost" onClick={() => setRule(r)}>Edit</Button></TD></TR>
                ))}</TBody>
              </Table>
            </CardContent>
          )}
        </Card>
      </div>
      {purpose && <PurposeDialog p={purpose} onClose={() => setPurpose(null)} />}
      {rule && <RuleDialog r={rule} onClose={() => setRule(null)} />}
    </>
  );
}

function PurposeDialog({ p, onClose }: { p: Schemas["Purpose"]; onClose: () => void }) {
  const [f, setF] = useState({ name: p.name, description: p.description, lawful_basis: p.lawful_basis, basis_note: p.basis_note, active: p.active });
  return (
    <FormDialog wide title={`Edit ${p.name}`} description="Changing a basis does not change what people already decided; their records keep the basis that applied." success="Purpose updated" onClose={onClose}
      onSubmit={() => fetchClient.PATCH("/api/v1/admin/governance/purposes/{purposeID}", { params: { path: { purposeID: p.id } }, body: f })}>
      <Field label="Name" htmlFor="name"><Input id="name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label="Description" htmlFor="desc"><Textarea id="desc" rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></Field>
      <Field label="Lawful basis" htmlFor="basis"><Select id="basis" value={f.lawful_basis} onChange={(e) => setF({ ...f, lawful_basis: e.target.value })} disabled={p.kind === "acknowledgement"}>
        {Object.entries(basisLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
      <Field label="Basis note" htmlFor="note"><Textarea id="note" rows={2} value={f.basis_note} onChange={(e) => setF({ ...f, basis_note: e.target.value })} /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" className="size-4" checked={f.active} onChange={(e) => setF({ ...f, active: e.target.checked })} /> Active</label>
    </FormDialog>
  );
}

function RuleDialog({ r, onClose }: { r: Schemas["RetentionRule"]; onClose: () => void }) {
  const [f, setF] = useState({ retention: r.retention, basis: r.basis, end_of_period: r.end_of_period });
  return (
    <FormDialog title={r.category} success="Retention rule updated" onClose={onClose}
      onSubmit={() => fetchClient.PATCH("/api/v1/admin/governance/retention/{ruleID}", { params: { path: { ruleID: r.id } }, body: f })}>
      <Field label="Kept for" htmlFor="ret"><Input id="ret" value={f.retention} onChange={(e) => setF({ ...f, retention: e.target.value })} /></Field>
      <Field label="Basis" htmlFor="basis"><Textarea id="basis" rows={2} value={f.basis} onChange={(e) => setF({ ...f, basis: e.target.value })} /></Field>
      <Field label="At the end of the period" htmlFor="end"><Textarea id="end" rows={2} value={f.end_of_period} onChange={(e) => setF({ ...f, end_of_period: e.target.value })} /></Field>
    </FormDialog>
  );
}
