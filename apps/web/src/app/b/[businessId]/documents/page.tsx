"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Download, FileText, Link2, Trash2, Upload } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { FilterBar, FilterSelect } from "@/components/data/filter-bar";
import { FormDialog } from "@/components/forms/form-dialog";
import { PageHeader } from "@/components/shell/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Empty, ErrorNote, Skeleton } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/input";
import { Table, TBody, TD, TH, THead, TR } from "@/components/ui/table";
import { $api, fetchClient } from "@/lib/api/client";
import { date, titleCase } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { useFilters } from "@/lib/hooks/search-params";
import { documentCategories, recordLabel, recordPath } from "@/lib/documents";
import { upload } from "@/lib/upload";

const categories = documentCategories;
const size = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`);

export default function DocumentsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const { values, set, query } = useFilters(["category", "linked_type"] as const);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/documents", { params: { path, query } });
  const [adding, setAdding] = useState(false);
  const [linking, setLinking] = useState<{ id: string; name: string } | null>(null);
  const rows = q.data?.data ?? [];

  async function remove(id: string, name: string) {
    if (!confirm(`Remove ${name}? The record that it was held stays in the audit log.`)) return;
    try {
      await fetchClient.DELETE("/api/v1/businesses/{businessID}/documents/{id}", { params: { path: { ...path, id } } });
      toast.success("Document removed");
      qc.invalidateQueries();
    } catch (err) {
      applyApiError(err);
    }
  }

  return (
    <>
      <PageHeader eyebrow="Operations" title="Documents" description="One library for contracts, quotes, statements, warranties and staff papers. A file can be linked to several records, and each is fingerprinted (SHA-256) so you can prove it has not changed."
        actions={can("documents.manage") && <Button onClick={() => setAdding(true)}><Upload /> Upload</Button>} />
      <FilterBar>
        <FilterSelect label="Category" value={values.category} onChange={(category) => set({ category })} options={[{ value: "", label: "All categories" }, ...categories.map((c) => ({ value: c, label: titleCase(c) }))]} />
        <FilterSelect label="Linked to" value={values.linked_type} onChange={(linked_type) => set({ linked_type })} options={[{ value: "", label: "Any record" }, ...Object.entries(recordLabel).map(([value, label]) => ({ value, label }))]} />
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty icon={FileText} title="No documents" body="Upload bank statements, tax clearance and CIPC papers; the funding pack lists them." /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>File</TH><TH>Category</TH><TH>Linked to</TH><TH>Period end</TH><TH>Uploaded</TH><TH numeric>Size</TH><TH className="w-px"><span className="sr-only">Actions</span></TH></TR></THead>
            <TBody>
              {rows.map((d) => (
                <TR key={d.id}>
                  <TD>
                    <a className="inline-flex items-center gap-1.5 font-medium hover:underline" href={`/api/v1/businesses/${businessID}/documents/${d.id}/download`}><Download className="size-3.5" aria-hidden />{d.filename}</a>
                    <span className="block font-mono text-[11px] text-muted-foreground" title={d.sha256}>{d.sha256.slice(0, 16)}</span>
                  </TD>
                  <TD>{titleCase(d.category)}</TD>
                  <TD>
                    <span className="flex flex-wrap gap-1">
                      {(d.links ?? []).map((l) => (
                        <Link key={`${l.entity_type}-${l.entity_id}`} href={`/b/${businessID}${recordPath[l.entity_type]?.(l.entity_id) ?? ""}`} className="rounded bg-muted px-1.5 py-0.5 text-xs hover:underline">{recordLabel[l.entity_type] ?? l.entity_type}</Link>
                      ))}
                      {(d.links ?? []).length === 0 && <span className="text-xs text-muted-foreground">Not linked</span>}
                    </span>
                  </TD>
                  <TD>{d.period_end ? date(d.period_end) : "-"}</TD>
                  <TD className="text-muted-foreground">{date(d.created_at)}<span className="block text-xs">{d.uploaded_by}</span></TD>
                  <TD numeric className="text-muted-foreground">{size(d.size_bytes)}</TD>
                  <TD className="whitespace-nowrap">{can("documents.manage") && (
                    <>
                      <Button size="icon" variant="ghost" aria-label={`Link ${d.filename} to a record`} onClick={() => setLinking({ id: d.id, name: d.filename })}><Link2 /></Button>
                      <Button size="icon" variant="ghost" aria-label={`Remove ${d.filename}`} onClick={() => remove(d.id, d.filename)}><Trash2 /></Button>
                    </>
                  )}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {adding && <UploadDialog onClose={() => setAdding(false)} />}
      {linking && <LinkDialog doc={linking} onClose={() => setLinking(null)} />}
    </>
  );
}

function UploadDialog({ onClose }: { onClose: () => void }) {
  const { businessID } = useBiz();
  const [file, setFile] = useState<File | null>(null);
  const [v, setV] = useState({ category: "bank_statement", period_end: "" });
  return (
    <FormDialog title="Upload a document" submitLabel="Upload" success="Uploaded" onClose={onClose} disabled={!file}
      onSubmit={() => upload(`/api/v1/businesses/${businessID}/documents`, { file: file!, category: v.category, ...(v.period_end ? { period_end: v.period_end } : {}) })}>
      <Field label="File" htmlFor="up-file" hint="PDF, image, CSV, OFX, XLSX or DOCX"><Input id="up-file" type="file" required className="h-auto py-2" accept=".pdf,.png,.jpg,.jpeg,.webp,.csv,.txt,.ofx,.xlsx,.docx" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Category" htmlFor="up-cat"><Select id="up-cat" value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>{categories.map((c) => <option key={c} value={c}>{titleCase(c)}</option>)}</Select></Field>
        <Field label="Period it covers, ending" htmlFor="up-pe" hint="For statements and accounts"><Input id="up-pe" type="date" value={v.period_end} onChange={(e) => setV({ ...v, period_end: e.target.value })} /></Field>
      </div>
    </FormDialog>
  );
}

/** Link a document to another record: a customer, project, employee, asset and so on. */
function LinkDialog({ doc, onClose }: { doc: { id: string; name: string }; onClose: () => void }) {
  const { path } = useBiz();
  const [type, setType] = useState("customer");
  const [id, setId] = useState("");
  const options = useRecordOptions(type);
  return (
    <FormDialog title={`Link ${doc.name}`} description="The document stays in one place and shows on each linked record." submitLabel="Link" success="Document linked" onClose={onClose} disabled={!id}
      onSubmit={() => fetchClient.POST("/api/v1/businesses/{businessID}/documents/{id}/links", { params: { path: { ...path, id: doc.id } }, body: { entity_type: type, entity_id: id } })}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Record type" htmlFor="lk-type">
          <Select id="lk-type" value={type} onChange={(e) => { setType(e.target.value); setId(""); }}>
            {["customer", "lead", "project", "task", "employee", "asset_register", "supplier", "workflow_run"].map((t) => <option key={t} value={t}>{recordLabel[t]}</option>)}
          </Select>
        </Field>
        <Field label="Record" htmlFor="lk-id">
          <Select id="lk-id" value={id} onChange={(e) => setId(e.target.value)}>
            <option value="">Choose one</option>
            {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </Select>
        </Field>
      </div>
    </FormDialog>
  );
}

function useRecordOptions(type: string): { id: string; name: string }[] {
  const { path } = useBiz();
  const on = (t: string) => ({ enabled: type === t });
  const customers = $api.useQuery("get", "/api/v1/businesses/{businessID}/customers", { params: { path } }, on("customer"));
  const leads = $api.useQuery("get", "/api/v1/businesses/{businessID}/leads", { params: { path, query: { status: "all" } } }, on("lead"));
  const projects = $api.useQuery("get", "/api/v1/businesses/{businessID}/work/projects", { params: { path, query: { status: "all" } } }, on("project"));
  const tasks = $api.useQuery("get", "/api/v1/businesses/{businessID}/tasks", { params: { path, query: { view: "all" } } }, on("task"));
  const employees = $api.useQuery("get", "/api/v1/businesses/{businessID}/employees", { params: { path } }, on("employee"));
  const assets = $api.useQuery("get", "/api/v1/businesses/{businessID}/asset-register", { params: { path, query: { status: "all" } } }, on("asset_register"));
  const suppliers = $api.useQuery("get", "/api/v1/businesses/{businessID}/suppliers", { params: { path } }, on("supplier"));
  const runs = $api.useQuery("get", "/api/v1/businesses/{businessID}/workflow-runs", { params: { path, query: { status: "all" } } }, on("workflow_run"));
  switch (type) {
    case "customer": return (customers.data?.data ?? []).map((c) => ({ id: c.id, name: c.name }));
    case "lead": return (leads.data?.data ?? []).map((l) => ({ id: l.id, name: `${l.number} ${l.contact_name}` }));
    case "project": return (projects.data?.data ?? []).map((p) => ({ id: p.id, name: `${p.code} ${p.name}` }));
    case "task": return (tasks.data?.data ?? []).map((t) => ({ id: t.id, name: `${t.number} ${t.title}` }));
    case "employee": return (employees.data?.data ?? []).map((e) => ({ id: e.id, name: e.full_name }));
    case "asset_register": return (assets.data?.data ?? []).map((a) => ({ id: a.id, name: `${a.tag} ${a.name}` }));
    case "supplier": return (suppliers.data?.data ?? []).map((s) => ({ id: s.id, name: s.name }));
    case "workflow_run": return (runs.data?.data ?? []).map((r) => ({ id: r.id, name: `${r.number} ${r.name}` }));
    default: return [];
  }
}
