"use client";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { fetchClient } from "@/lib/api/client";
import { applyApiError } from "@/lib/forms";
import { useBiz } from "@/lib/hooks/business";

/** Excluding keeps the line on record with its reason; it can be included again later. */
export function ExcludeDialog({ lineId, onClose, onDone }: { lineId: string; onClose: () => void; onDone?: () => void }) {
  const { path } = useBiz();
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Exclude this statement line" description="Use this for lines that are not real movements of money, such as duplicates in the bank's export.">
        <form className="grid gap-4" onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await fetchClient.POST("/api/v1/businesses/{businessID}/bank-transactions/{id}/exclude", { params: { path: { ...path, id: lineId } }, body: { reason } });
            toast.success("Line excluded");
            qc.invalidateQueries();
            onClose();
            onDone?.();
          } catch (err) {
            applyApiError(err);
          } finally {
            setBusy(false);
          }
        }}>
          <Field label="Reason" htmlFor="ex-reason"><Input id="ex-reason" required value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Duplicate of the line above" /></Field>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={!reason.trim()}>Exclude</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
