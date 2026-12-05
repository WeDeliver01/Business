"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Download, FileText, Trash2, Upload } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { FilterBar, FilterSelect } from "@/components/data/filter-bar";
import { SettingsNav } from "@/components/docs/navs";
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
import { upload } from "@/lib/upload";

const categories = ["bank_statement", "invoice", "bill", "receipt", "quote", "contract", "tax", "registration", "financial_statement", "management_accounts", "asset_register", "other"];
const size = (b: number) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(0)} KB` : `${(b / 1048576).toFixed(1)} MB`);

export default function DocumentsPage() {
  const { businessID, path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const { values, set, query } = useFilters(["category"] as const);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/documents", { params: { path, query } });
  const [adding, setAdding] = useState(false);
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
      <PageHeader title="Settings" description="Statements, contracts, tax and registration papers. Each file is fingerprinted (SHA-256) so you can prove it has not changed."
        actions={can("documents.manage") && <Button onClick={() => setAdding(true)}><Upload /> Upload</Button>} />
      <SettingsNav />
      <FilterBar>
        <FilterSelect label="Category" value={values.category} onChange={(category) => set({ category })} options={[{ value: "", label: "All categories" }, ...categories.map((c) => ({ value: c, label: titleCase(c) }))]} />
      </FilterBar>
      <ErrorNote error={q.error} className="mb-4" />
      <Card>
        {q.isPending ? <div className="p-6"><Skeleton className="h-48" /></div> : rows.length === 0 ? <Empty icon={FileText} title="No documents" body="Upload bank statements, tax clearance and CIPC papers; the funding pack lists them." /> : (
          <Table>
            <THead><TR className="hover:bg-transparent"><TH>File</TH><TH>Category</TH><TH>Period end</TH><TH>Uploaded</TH><TH numeric>Size</TH><TH className="w-px"><span className="sr-only">Actions</span></TH></TR></THead>
            <TBody>
              {rows.map((d) => (
                <TR key={d.id}>
                  <TD>
                    <a className="inline-flex items-center gap-1.5 font-medium hover:underline" href={`/api/v1/businesses/${businessID}/documents/${d.id}/download`}><Download className="size-3.5" aria-hidden />{d.filename}</a>
                    <span className="block font-mono text-[11px] text-muted-foreground" title={d.sha256}>{d.sha256.slice(0, 16)}</span>
                  </TD>
                  <TD>{titleCase(d.category)}{d.linked_type && <span className="block text-xs text-muted-foreground">on a {d.linked_type.replace("_", " ")}</span>}</TD>
                  <TD>{d.period_end ? date(d.period_end) : "-"}</TD>
                  <TD className="text-muted-foreground">{date(d.created_at)}<span className="block text-xs">{d.uploaded_by}</span></TD>
                  <TD numeric className="text-muted-foreground">{size(d.size_bytes)}</TD>
                  <TD>{can("documents.manage") && <Button size="icon" variant="ghost" aria-label={`Remove ${d.filename}`} onClick={() => remove(d.id, d.filename)}><Trash2 /></Button>}</TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Card>
      {adding && <UploadDialog onClose={() => setAdding(false)} />}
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
