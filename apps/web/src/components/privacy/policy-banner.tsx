"use client";
import { useQueryClient } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { $api, fetchClient } from "@/lib/api/client";
import { date } from "@/lib/format";
import { applyApiError } from "@/lib/forms";
import { useMe } from "@/lib/hooks/business";

/**
 * Asks a person to acknowledge legal documents that changed materially since they last did.
 * Processing that depends on a document waits on the server until they do; this only tells them.
 */
export function PolicyBanner() {
  // /me carries the count, so the full list is fetched only when something is pending.
  const due = (useMe().data?.policy_updates_pending ?? 0) > 0;
  const q = $api.useQuery("get", "/api/v1/me/privacy", {}, { staleTime: 5 * 60_000, retry: false, enabled: due });
  const [open, setOpen] = useState(false);
  const pending = q.data?.pending ?? [];
  if (!due || pending.length === 0) return null;
  return (
    <>
      <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-warning-wash bg-warning-wash/60 px-4 py-2.5 text-sm md:px-8 print:hidden">
        <FileText className="size-4 shrink-0 text-warning" aria-hidden />
        <p className="flex-1">
          <span className="font-semibold">{pending.length === 1 ? `Our ${pending[0]?.title} has changed.` : "Some of our legal documents have changed."}</span>{" "}
          Please read and acknowledge the update. Features that depend on it are paused until you do.
        </p>
        <button type="button" onClick={() => setOpen(true)} className="font-semibold underline underline-offset-4">Review the update</button>
      </div>
      {open && <AcknowledgeDialog onClose={() => setOpen(false)} />}
    </>
  );
}

export function AcknowledgeDialog({ onClose }: { onClose: () => void }) {
  const q = $api.useQuery("get", "/api/v1/me/privacy", {});
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const pending = q.data?.pending ?? [];
  async function acknowledge() {
    setBusy(true);
    try {
      await fetchClient.POST("/api/v1/me/privacy/acknowledge", { body: { document_ids: pending.map((d) => d.id) } });
      toast.success("Thank you. Your acknowledgement is recorded.");
      await qc.invalidateQueries();
      onClose();
    } catch (err) {
      applyApiError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Updated legal documents" description="Read each update in full. Earlier versions stay available.">
        <ul className="grid gap-3">
          {pending.map((d) => (
            <li key={d.id} className="rounded-lg border p-4">
              <p className="font-semibold">{d.title}, version {d.version}</p>
              <p className="mt-1 text-sm text-muted-foreground">{d.summary}</p>
              <p className="mt-2 text-sm"><Link href={`/legal/${d.document_type}`} target="_blank" rel="noopener" className="font-semibold underline underline-offset-4">Read the full text</Link>
                <span className="text-muted-foreground"> · in force since {date(d.effective_at)}</span></p>
            </li>
          ))}
        </ul>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>Later</Button>
          <Button onClick={acknowledge} loading={busy} disabled={pending.length === 0}>I have read {pending.length === 1 ? "this update" : "these updates"}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
