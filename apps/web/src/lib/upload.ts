import { ApiError } from "@/lib/api/client";

/** Multipart upload through the same origin, with the CSRF header the API requires for cookies. */
export async function upload<T>(url: string, fields: Record<string, string | Blob>): Promise<T> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const res = await fetch(url, { method: "POST", body: form, credentials: "same-origin", headers: { "X-Requested-With": "fetch" } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = body.error ?? {};
    throw new ApiError(res.status, e.code ?? "error", e.message ?? res.statusText, e.fields ?? {}, e.request_id);
  }
  return body as T;
}
