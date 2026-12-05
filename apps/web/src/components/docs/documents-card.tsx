"use client";
import { useQueryClient } from "@tanstack/react-query";
import { Download, FileText, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { $api } from "@/lib/api/client";
import { date } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useBiz, useCan } from "@/lib/hooks/business";
import { documentCategories } from "@/lib/documents";
import { upload } from "@/lib/upload";

/** Source documents attached to a record. Files are stored with their SHA-256 and every download is audited. */
export function DocumentsCard({ linkedType, linkedId, title = "Documents", icon: Icon = FileText, category = linkedType }: {
  linkedType: string; linkedId: string; title?: string; icon?: React.ComponentType<{ className?: string }>; category?: string;
}) {
  const { businessID, path } = useBiz();
  const can = useCan();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/documents", { params: { path, query: { linked_type: linkedType, linked_id: linkedId } } });
  const docs = q.data?.data ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Icon className="size-4 text-muted-foreground" />{title}</CardTitle>
        {can("documents.manage") && (
          <>
            <input ref={input} type="file" className="sr-only" accept=".pdf,.png,.jpg,.jpeg,.webp,.csv,.xlsx,.docx" aria-label="Choose a file"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                if (!f) return;
                setBusy(true);
                try {
                  await upload(`/api/v1/businesses/${businessID}/documents`, { file: f, category: (documentCategories as readonly string[]).includes(category) ? category : "other", linked_type: linkedType, linked_id: linkedId });
                  toast.success(`${f.name} attached`);
                  qc.invalidateQueries({ queryKey: ["get", "/api/v1/businesses/{businessID}/documents"] });
                } catch (err) {
                  applyApiError(err);
                } finally {
                  setBusy(false);
                  e.target.value = "";
                }
              }} />
            <Button variant="secondary" size="sm" loading={busy} onClick={() => input.current?.click()}><Upload /> Attach</Button>
          </>
        )}
      </CardHeader>
      <CardContent>
        {docs.length === 0 ? <p className="text-sm text-muted-foreground">{linkedType === "bill" || linkedType === "invoice" ? "Nothing attached. Funders and auditors ask for the source document behind every bill." : "Nothing attached yet. Files added here stay in the shared document store, linked to this record."}</p> : (
          <ul className="grid gap-2">
            {docs.map((d) => (
              <li key={d.id} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">{d.filename} <span className="text-muted-foreground">· {Math.ceil(d.size_bytes / 1024)} KB · {date(d.created_at)}</span></span>
                <a href={`/api/v1/businesses/${businessID}/documents/${d.id}/download`} className="inline-flex items-center gap-1 font-semibold hover:underline"><Download className="size-4" /> Download</a>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}
