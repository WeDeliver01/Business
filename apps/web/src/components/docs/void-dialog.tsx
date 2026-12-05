"use client";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/input";
import { today } from "@/lib/format";
import { applyApiError } from "@/lib/forms";

/** Voiding never edits the original: the ledger posts a reversing entry on the date given. */
export function VoidDialog({ open, onOpenChange, title, onConfirm, withDate = true, cta = "Void and reverse" }: {
  open: boolean; onOpenChange: (o: boolean) => void; title: string; withDate?: boolean; cta?: string;
  onConfirm: (reason: string, date: string) => Promise<unknown>;
}) {
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const [d, setD] = useState(today());
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={title} description="The original stays in the books. A reversing entry is posted and both are kept in the audit trail.">
        <form className="grid gap-4"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            try {
              await onConfirm(reason, d);
              toast.success("Reversed");
              qc.invalidateQueries();
              onOpenChange(false);
            } catch (err) {
              applyApiError(err);
            } finally {
              setBusy(false);
            }
          }}>
          <Field label="Reason" htmlFor="void-reason"><Textarea id="void-reason" required value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          {withDate && <Field label="Reversal date" htmlFor="void-date" hint="Must fall in an open period"><Input id="void-date" type="date" value={d} onChange={(e) => setD(e.target.value)} /></Field>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="destructive" loading={busy} disabled={!reason.trim()}>{cta}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
