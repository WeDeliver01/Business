import createFetchClient from "openapi-fetch";
import createQueryClient from "openapi-react-query";
import type { components, paths } from "./schema";

export type Schemas = components["schemas"];

/** An error returned by the API in its envelope: { error: { code, message, fields, request_id } }. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields: Record<string, string> = {},
    public requestId?: string,
  ) {
    super(message);
  }
}

let refreshing: Promise<boolean> | null = null;

/** One refresh at a time: concurrent 401s wait on the same rotation. */
function refresh(): Promise<boolean> {
  refreshing ??= fetch("/api/v1/auth/refresh", {
    method: "POST",
    credentials: "same-origin",
    headers: { "X-Requested-With": "fetch" },
  })
    .then((r) => r.ok)
    .catch(() => false)
    .finally(() => {
      setTimeout(() => (refreshing = null), 0);
    });
  return refreshing;
}

/** Sends the CSRF header, and on an expired access token refreshes once and retries. */
async function authFetch(input: Request): Promise<Response> {
  const req = input.clone();
  req.headers.set("X-Requested-With", "fetch");
  const retry = req.clone();
  const res = await fetch(req, { credentials: "same-origin" });
  if (res.status !== 401 || new URL(req.url).pathname.startsWith("/api/v1/auth/")) {
    return res;
  }
  if (await refresh()) {
    return fetch(retry, { credentials: "same-origin" });
  }
  if (typeof window !== "undefined" && !window.location.pathname.startsWith("/login")) {
    const next = encodeURIComponent(window.location.pathname + window.location.search);
    window.location.assign(`/login?next=${next}`);
  }
  return res;
}

export const fetchClient = createFetchClient<paths>({
  baseUrl: typeof window === "undefined" ? (process.env.API_URL ?? "http://localhost:8080") : "",
  fetch: authFetch,
});

// openapi-fetch hands back { data, error }: turn the error envelope into a thrown ApiError so
// TanStack Query sees failures as failures.
fetchClient.use({
  async onResponse({ response }) {
    if (response.ok) return undefined;
    let body: { error?: { code?: string; message?: string; fields?: Record<string, string> | null; request_id?: string } } = {};
    try {
      body = await response.clone().json();
    } catch {
      /* not JSON */
    }
    const e = body.error ?? {};
    throw new ApiError(response.status, e.code ?? "error", e.message ?? response.statusText, e.fields ?? {}, e.request_id);
  },
});

export const $api = createQueryClient(fetchClient);
