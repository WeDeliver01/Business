"use client";
import { Mail, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { SettingsNav } from "@/components/docs/navs";
import { FormDialog } from "@/components/forms/form-dialog";
import { AcknowledgeDialog } from "@/components/privacy/policy-banner";
import { PurposeList } from "@/components/privacy/purposes";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Select, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient } from "@/lib/api/client";
import { date } from "@/lib/format";
import { useBiz } from "@/lib/hooks/business";

const requestKinds: [string, string][] = [
  ["access", "A copy of my information"], ["correction", "Correct my information"], ["deletion", "Delete my information"],
  ["objection", "Object to processing"], ["withdrawal", "Withdraw a permission"], ["complaint", "Make a complaint"], ["other", "Something else"],
];

const methodLabels: Record<string, string> = {
  registration: "At registration", privacy_settings: "Privacy settings", policy_update: "Policy update", funding_form: "Funding form",
  sharing_authorisation: "Sharing authorisation", support: "Support", migration: "Migration",
};

export default function PrivacyPage() {
  const { path, businessID } = useBiz();
  const account = $api.useQuery("get", "/api/v1/me/privacy", {});
  const business = $api.useQuery("get", "/api/v1/businesses/{businessID}/privacy", { params: { path } });
  const records = $api.useQuery("get", "/api/v1/me/privacy/records", {});
  const [dialog, setDialog] = useState<"request" | "acknowledge" | null>(null);
  const a = account.data;
  const b = business.data;
  return (
    <>
      <PageHeader title="Settings" description="Privacy and data permissions: what we hold, why, what you have allowed, and how to ask us about it."
        actions={<Button variant="secondary" onClick={() => setDialog("request")}><Mail /> Make a privacy request</Button>} />
      <SettingsNav />
      {account.error || business.error ? <ErrorNote error={account.error ?? business.error} /> : !a || !b ? <Skeleton className="h-96" /> : (
        <div className="grid gap-6">
          {(a.pending ?? []).length > 0 && (
            <Card className="border-warning-wash">
              <CardHeader>
                <div><CardTitle>Updates to acknowledge</CardTitle><CardDescription>Features that depend on these documents are paused until you acknowledge them.</CardDescription></div>
                <Button onClick={() => setDialog("acknowledge")}>Review</Button>
              </CardHeader>
            </Card>
          )}
          <div className="grid gap-6 xl:grid-cols-2">
            <Card>
              <CardHeader><div><CardTitle>Your account</CardTitle><CardDescription>Choices that belong to you personally, in every business you use.</CardDescription></div></CardHeader>
              <CardContent><PurposeList purposes={a.purposes ?? []} /></CardContent>
            </Card>
            <Card>
              <CardHeader>
                <div><CardTitle>This business</CardTitle><CardDescription>{b.can_manage ? "Choices for the business. You can change them." : "Choices for the business. An owner or administrator can change them."}</CardDescription></div>
              </CardHeader>
              <CardContent><PurposeList purposes={b.purposes ?? []} businessId={businessID} canManage={b.can_manage} /></CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader><div><CardTitle>What information is used for</CardTitle><CardDescription>The categories of business information the platform uses, and for what. Nothing is shared with a funder without a separate authorisation.</CardDescription></div></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {(b.categories ?? []).map((c) => (
                <div key={c.key} className="rounded-lg border p-4">
                  <p className="font-semibold">{c.label}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{c.purpose}</p>
                  {(c.examples ?? []).length > 0 && <p className="mt-2 text-xs text-muted-foreground">For example: {(c.examples ?? []).join(", ")}</p>}
                </div>
              ))}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><div><CardTitle>Your privacy requests</CardTitle><CardDescription>We respond within 30 days.{a.information_officer && <> Our Information Officer: <a className="font-semibold text-foreground" href={`mailto:${a.information_officer}`}>{a.information_officer}</a>.</>}</CardDescription></div></CardHeader>
            <CardContent>
              {(a.requests ?? []).length === 0 ? <Empty icon={ShieldCheck} title="No requests" body="Ask for a copy of your information, a correction, deletion, or anything else about your privacy." /> : (
                <Table>
                  <THead><TR><TH>Reference</TH><TH>Request</TH><TH>Received</TH><TH>Due</TH><TH>Status</TH></TR></THead>
                  <TBody>
                    {(a.requests ?? []).map((r) => (
                      <TR key={r.id}><TD className="font-mono text-xs">{r.reference}</TD><TD>{requestKinds.find(([k]) => k === r.kind)?.[1] ?? r.kind}</TD>
                        <TD>{date(r.received_at)}</TD><TD>{date(r.due_at)}</TD><TD><StatusBadge status={r.status} /></TD></TR>
                    ))}
                  </TBody>
                </Table>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><div><CardTitle>History of your decisions</CardTitle><CardDescription>Every acknowledgement and permission you have given, changed or withdrawn. Nothing here is ever edited.</CardDescription></div></CardHeader>
            <CardContent>
              {!records.data ? <Skeleton className="h-40" /> : (
                <div className="overflow-x-auto">
                  <Table>
                    <THead><TR><TH>When</TH><TH>What</TH><TH>Decision</TH><TH>Where</TH><TH>Business</TH></TR></THead>
                    <TBody>
                      {(records.data.data ?? []).map((r) => (
                        <TR key={r.id}>
                          <TD className="whitespace-nowrap">{date(r.recorded_at)}</TD>
                          <TD>{r.purpose_name}{r.document_version && <span className="text-muted-foreground"> (version {r.document_version})</span>}</TD>
                          <TD><Badge tone={r.status === "granted" ? "good" : "neutral"}>{r.status === "granted" && r.document_version ? "acknowledged" : r.status}</Badge></TD>
                          <TD>{methodLabels[r.collection_method] ?? r.collection_method}</TD>
                          <TD>{r.business_name ?? "Your account"}</TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader><div><CardTitle>How long information is kept</CardTitle><CardDescription>See the <Link className="font-semibold text-foreground underline-offset-4 hover:underline" href="/legal/data_retention_policy">Data Retention Policy</Link> for the full text.</CardDescription></div></CardHeader>
            <CardContent className="overflow-x-auto">
              <Table>
                <THead><TR><TH>Information</TH><TH>Kept for</TH><TH>Why</TH></TR></THead>
                <TBody>{(b.retention ?? []).map((r) => <TR key={r.id}><TD className="font-medium">{r.category}</TD><TD>{r.retention}</TD><TD className="text-muted-foreground">{r.basis}</TD></TR>)}</TBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      )}
      {dialog === "acknowledge" && <AcknowledgeDialog onClose={() => setDialog(null)} />}
      {dialog === "request" && <RequestDialog businessId={businessID} onClose={() => setDialog(null)} />}
    </>
  );
}

function RequestDialog({ businessId, onClose }: { businessId: string; onClose: () => void }) {
  const [kind, setKind] = useState("access");
  const [detail, setDetail] = useState("");
  const [about, setAbout] = useState<"account" | "business">("account");
  return (
    <FormDialog title="Make a privacy request" description="We confirm it by email and respond within 30 days." submitLabel="Send request" success="Request received"
      onClose={onClose} onSubmit={() => about === "business"
        ? fetchClient.POST("/api/v1/businesses/{businessID}/privacy/requests", { params: { path: { businessID: businessId } }, body: { kind, detail } })
        : fetchClient.POST("/api/v1/me/privacy/requests", { body: { kind, detail } })}>
      <Field label="What would you like?" htmlFor="kind">
        <Select id="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
          {requestKinds.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </Select>
      </Field>
      <Field label="About" htmlFor="about">
        <Select id="about" value={about} onChange={(e) => setAbout(e.target.value as "account" | "business")}>
          <option value="account">My own account</option>
          <option value="business">This business</option>
        </Select>
      </Field>
      <Field label="Details" htmlFor="detail" hint="Say what you are asking for, in a sentence or two.">
        <Textarea id="detail" value={detail} onChange={(e) => setDetail(e.target.value)} rows={4} />
      </Field>
    </FormDialog>
  );
}
