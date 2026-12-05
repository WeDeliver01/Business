import type { FieldValues, Path, UseFormSetError } from "react-hook-form";
import { toast } from "sonner";
import { ApiError } from "@/lib/api/client";

/**
 * Shows an API failure where it belongs: validation messages on their fields, anything else as
 * a toast. Field keys from the API are JSON paths (lines.0.quantity), which match the form's.
 */
export function applyApiError<T extends FieldValues>(err: unknown, setError?: UseFormSetError<T>) {
  if (err instanceof ApiError) {
    const fields = Object.entries(err.fields ?? {});
    if (setError && fields.length) {
      for (const [k, v] of fields) setError(k as Path<T>, { type: "server", message: v });
      return;
    }
    toast.error(err.message);
    return;
  }
  toast.error(err instanceof Error ? err.message : "Something went wrong");
}
