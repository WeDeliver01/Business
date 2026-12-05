"use client";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { applyApiError } from "@/lib/forms";

/**
 * A dialog around one form: submits, shows the API's error where it belongs, refreshes queries
 * and closes on success. Field errors come back keyed by JSON name and are listed under the form.
 */
export function FormDialog({ title, description, submitLabel = "Save", success, onSubmit, onClose, wide, disabled, children }: {
  title: string; description?: string; submitLabel?: string; success: string; wide?: boolean; disabled?: boolean;
  onSubmit: () => Promise<unknown>; onClose: () => void; children: React.ReactNode;
}) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={title} description={description} wide={wide}>
        <form className="grid gap-4" onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setFields({});
          try {
            const r = await onSubmit();
            toast.success(success);
            qc.invalidateQueries();
            if (r !== keepOpen) onClose();
          } catch (err) {
            const f = (err as { fields?: Record<string, string> }).fields;
            if (f && Object.keys(f).length) setFields(f);
            else applyApiError(err);
          } finally {
            setBusy(false);
          }
        }}>
          {children}
          {Object.keys(fields).length > 0 && (
            <ul role="alert" className="rounded-lg bg-critical-wash/60 px-4 py-3 text-sm text-critical">
              {Object.entries(fields).map(([k, v]) => <li key={k}><span className="font-semibold">{k.replace(/_/g, " ")}</span> {v}</li>)}
            </ul>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={busy} disabled={disabled}>{submitLabel}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Return this from onSubmit to keep the dialog open, for example to show a result. */
export const keepOpen = Symbol("keepOpen");

/** Empty strings become null so optional ids and dates are sent as absent rather than invalid. */
export const orNull = (s: string) => (s.trim() === "" ? null : s.trim());
