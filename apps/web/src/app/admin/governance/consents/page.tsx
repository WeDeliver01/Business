"use client";
import { Search } from "lucide-react";
import { useState } from "react";
import { GovernanceNav } from "@/components/admin/funding";
import { documentLabels } from "@/components/privacy/legal-text";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";

export default function ConsentLookupPage() {
  const [input, setInput] = useState("");
  const [email, setEmail] = useState("");
  const q = $api.useQuery("get", "/api/v1/admin/governance/consents", { params: { query: { email } } }, { enabled: !!email, retry: false });
  const e = q.data;
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Consent lookup" description="The evidence for one person: every permission and acknowledgement they recorded, with the document version, how it was collected and from where. Each lookup is logged." />
      <GovernanceNav />
      <form className="mb-6 flex max-w-lg items-end gap-2" onSubmit={(ev) => { ev.preventDefault(); setEmail(input.trim()); }}>
        <Field label="Email address" htmlFor="email" className="flex-1"><Input id="email" type="email" value={input} onChange={(ev) => setInput(ev.target.value)} /></Field>
        <Button type="submit"><Search /> Look up</Button>
      </form>
      <ErrorNote error={q.error} className="mb-4" />
      {!email ? null : q.isPending ? <Skeleton className="h-64" /> : e && (
        <div className="grid gap-6">
          <Card>
            <CardHeader><div><CardTitle>{e.name}</CardTitle><CardDescription>{e.email}</CardDescription></div></CardHeader>
            <CardContent>
              {(e.pending ?? []).length > 0
                ? <p className="text-sm">Has not acknowledged: {(e.pending ?? []).map((d) => `${documentLabels[d.document_type] ?? d.document_type} ${d.version}`).join(", ")}.</p>
                : <p className="text-sm text-muted-foreground">Has acknowledged every current document.</p>}
            </CardContent>
          </Card>
          <Card>
            <CardHeader><div><CardTitle>Permission records</CardTitle><CardDescription>Append-only. The latest record for a purpose is the one in effect.</CardDescription></div></CardHeader>
            {(e.records ?? []).length === 0 ? <Empty title="No records" /> : (
              <Table>
                <THead><TR><TH>When</TH><TH>Purpose</TH><TH>Decision</TH><TH>Document</TH><TH>How</TH><TH>By</TH></TR></THead>
                <TBody>{(e.records ?? []).map((r) => (
                  <TR key={r.id}>
                    <TD>{date(r.recorded_at)}</TD>
                    <TD>{r.purpose_name}{r.business_name && <p className="text-xs text-muted-foreground">{r.business_name}</p>}</TD>
                    <TD><Badge tone={r.status === "granted" ? "good" : r.status === "withdrawn" || r.status === "declined" ? "warning" : "neutral"}>{r.status}</Badge></TD>
                    <TD>{r.document_type ? `${documentLabels[r.document_type] ?? r.document_type} ${r.document_version}` : "None"}</TD>
                    <TD>{r.collection_method.replaceAll("_", " ")}<p className="text-xs text-muted-foreground">{r.ip ?? ""}</p></TD>
                    <TD>{r.decided_by}</TD>
                  </TR>
                ))}</TBody>
              </Table>
            )}
          </Card>
          {(e.requests ?? []).length > 0 && (
            <Card>
              <CardHeader><div><CardTitle>Privacy requests</CardTitle></div></CardHeader>
              <CardContent><ul className="grid gap-1 text-sm">{(e.requests ?? []).map((r) => <li key={r.id}><span className="font-mono">{r.reference}</span> {r.kind}, {r.status}, received {date(r.received_at)}</li>)}</ul></CardContent>
            </Card>
          )}
        </div>
      )}
    </>
  );
}
