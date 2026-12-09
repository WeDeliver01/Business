"use client";
import { Plus } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { GovernanceNav } from "@/components/admin/funding";
import { FormDialog } from "@/components/forms/form-dialog";
import { documentLabels } from "@/components/privacy/legal-text";
import { PageHeader } from "@/components/shell/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient, type Schemas } from "@/lib/api/client";
import { date } from "@/lib/format";

type Doc = Schemas["PolicyDocument"];

export default function GovernanceDocumentsPage() {
  const q = $api.useQuery("get", "/api/v1/admin/governance/documents");
  const [edit, setEdit] = useState<{ doc?: Doc; from?: Doc } | null>(null);
  const [publish, setPublish] = useState<Doc | null>(null);
  const rows = q.data?.data ?? [];
  return (
    <>
      <PageHeader eyebrow="Platform console" title="Data governance"
        description="Legal documents are versioned. Published wording never changes: write a new version, have counsel approve it, then publish. A material change asks everyone to acknowledge it."
        actions={<Button onClick={() => setEdit({})}><Plus /> New document version</Button>} />
      <GovernanceNav />
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <Skeleton className="m-6 h-64" /> : rows.length === 0 ? <Empty title="No documents" /> : (
          <Table>
            <THead><TR><TH>Document</TH><TH>Version</TH><TH>Status</TH><TH>Counsel</TH><TH>Effective</TH><TH /></TR></THead>
            <TBody>{rows.map((d) => (
              <TR key={d.id}>
                <TD><p className="font-medium">{documentLabels[d.document_type] ?? d.document_type}</p><p className="text-xs text-muted-foreground">{d.title}</p></TD>
                <TD className="tabular">{d.version}{d.material && <p className="text-xs text-muted-foreground">Material</p>}</TD>
                <TD><Badge tone={d.status === "published" ? "good" : d.status === "draft" ? "accent" : "neutral"}>{d.status}</Badge></TD>
                <TD>{d.legal_reviewed ? <Badge tone="good">Approved</Badge> : <Badge tone="warning">Not reviewed</Badge>}</TD>
                <TD>{d.effective_at ? date(d.effective_at) : <span className="text-muted-foreground">Not yet</span>}</TD>
                <TD><div className="flex flex-wrap justify-end gap-1">
                  {d.status === "published" && <Button size="sm" variant="ghost" asChild><Link href={`/legal/${d.document_type}`} target="_blank">View</Link></Button>}
                  {d.status === "draft" && <Button size="sm" variant="ghost" onClick={() => setEdit({ doc: d })}>Edit</Button>}
                  {d.status === "draft" && <Button size="sm" variant="ghost" onClick={() => setPublish(d)}>Publish</Button>}
                  {d.status !== "draft" && <Button size="sm" variant="ghost" onClick={() => setEdit({ from: d })}>New version</Button>}
                </div></TD>
              </TR>
            ))}</TBody>
          </Table>
        )}
      </Card>
      {edit && <DocumentDialog doc={edit.doc} from={edit.from} onClose={() => setEdit(null)} />}
      {publish && (
        <FormDialog title={`Publish ${documentLabels[publish.document_type] ?? publish.document_type} ${publish.version}?`}
          description={publish.material ? "This replaces the current version. It is a material change, so everyone is emailed and asked to acknowledge it, and processing that depends on it waits for their acknowledgement." : "This replaces the current version. It is not marked material, so nobody is asked to acknowledge it."}
          submitLabel="Publish" success="Published" onClose={() => setPublish(null)}
          onSubmit={async () => {
            const { data } = await fetchClient.POST("/api/v1/admin/governance/documents/{documentID}/publish", { params: { path: { documentID: publish.id } } });
            if (data?.notified) toast.message(`${data.notified} people will be asked to acknowledge it`);
          }}>
          <span />
        </FormDialog>
      )}
    </>
  );
}

function DocumentDialog({ doc, from, onClose }: { doc?: Doc; from?: Doc; onClose: () => void }) {
  const src = doc ?? from;
  const full = $api.useQuery("get", "/api/v1/admin/governance/documents/{documentID}", { params: { path: { documentID: src?.id ?? "" } } }, { enabled: !!src });
  const [f, setF] = useState<{ document_type: string; version: string; title: string; summary: string; content: string | null; material: boolean; legal_reviewed: boolean }>({
    document_type: src?.document_type ?? "", version: doc?.version ?? "", title: src?.title ?? "", summary: doc?.summary ?? "",
    content: src ? null : "", material: doc?.material ?? true, legal_reviewed: doc?.legal_reviewed ?? false,
  });
  const content = f.content ?? full.data?.content ?? "";
  const set = (k: "document_type" | "version" | "title" | "summary") => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setF({ ...f, [k]: e.target.value });
  const body = { ...f, content };
  return (
    <FormDialog wide title={doc ? `Edit draft ${doc.version}` : "New document version"} description="Wording here is a framework. Have counsel approve it before ticking the box below." success="Draft saved" onClose={onClose}
      onSubmit={() => doc ? fetchClient.PATCH("/api/v1/admin/governance/documents/{documentID}", { params: { path: { documentID: doc.id } }, body })
        : fetchClient.POST("/api/v1/admin/governance/documents", { body })}>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Document" htmlFor="type"><Select id="type" value={f.document_type} onChange={set("document_type")} disabled={!!src}>
          <option value="">Choose</option>{Object.entries(documentLabels).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label="Version" htmlFor="version"><Input id="version" value={f.version} onChange={set("version")} placeholder={from ? `after ${from.version}` : "1.1"} /></Field>
        <Field label="Title" htmlFor="title"><Input id="title" value={f.title} onChange={set("title")} /></Field>
      </div>
      <Field label="What changed (shown to people asked to acknowledge)" htmlFor="summary"><Textarea id="summary" rows={2} value={f.summary} onChange={set("summary")} /></Field>
      <Field label="Wording (## for headings, - for list items)" htmlFor="content">
        <Textarea id="content" rows={14} className="font-mono text-xs" value={content} onChange={(e) => setF({ ...f, content: e.target.value })} />
      </Field>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 size-4" checked={f.material} onChange={(e) => setF({ ...f, material: e.target.checked })} />
        <span>Material change: people must acknowledge it before processing that depends on it continues.</span></label>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-0.5 size-4" checked={f.legal_reviewed} onChange={(e) => setF({ ...f, legal_reviewed: e.target.checked })} />
        <span>Counsel has approved this wording. Needed to publish; for the funding disclosure and authorisation it also switches on what depends on them.</span></label>
    </FormDialog>
  );
}

