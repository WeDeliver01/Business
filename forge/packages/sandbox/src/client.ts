import { signRequest } from "./server.js";
import {
  SandboxError,
  type CreateSandboxRequest,
  type ExecResult,
  type FileEntry,
  type SandboxApi,
  type SandboxInfo,
  type SearchHit,
} from "./types.js";

/** The worker's view of a sandbox controller. Errors come back as SandboxError with the same codes. */
export class SandboxClient implements SandboxApi {
  constructor(
    private readonly baseUrl: string,
    private readonly secret: string,
  ) {}

  private async call<T>(method: string, path: string, payload?: unknown, timeoutMs = 3_700_000): Promise<T> {
    const text = payload === undefined ? "" : JSON.stringify(payload);
    const ts = String(Date.now());
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers: {
        "content-type": "application/json",
        "x-forge-timestamp": ts,
        "x-forge-signature": signRequest(this.secret, method, path, text === "{}" ? "" : text, ts),
      },
      body: text || undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 204) return undefined as T;
    const json = (await res.json()) as { error?: string; message?: string };
    if (!res.ok) {
      const code = (
        ["not_found", "path_denied", "command_denied", "invalid"].includes(json.error ?? "")
          ? json.error
          : "failed"
      ) as SandboxError["code"];
      throw new SandboxError(code, json.message ?? json.error ?? `Sandbox controller returned ${res.status}`);
    }
    return json as T;
  }

  create(req: CreateSandboxRequest) {
    return this.call<SandboxInfo>("POST", "/sandboxes", req);
  }
  info(id: string) {
    return this.call<SandboxInfo>("GET", `/sandboxes/${id}`);
  }
  exec(id: string, command: string, opts: { timeoutMs?: number } = {}) {
    return this.call<ExecResult>("POST", `/sandboxes/${id}/exec`, { command, ...opts });
  }
  readFile(id: string, path: string, opts: { startLine?: number; endLine?: number } = {}) {
    return this.call<{ path: string; content: string; totalLines: number }>("POST", `/sandboxes/${id}/read`, {
      path,
      ...opts,
    });
  }
  writeFile(id: string, path: string, content: string) {
    return this.call<{ path: string; bytes: number }>("POST", `/sandboxes/${id}/write`, { path, content });
  }
  listFiles(id: string, opts: { prefix?: string; limit?: number } = {}) {
    return this.call<FileEntry[]>("POST", `/sandboxes/${id}/list`, opts);
  }
  search(id: string, pattern: string, opts: { glob?: string; limit?: number } = {}) {
    return this.call<SearchHit[]>("POST", `/sandboxes/${id}/search`, { pattern, ...opts });
  }
  diff(id: string) {
    return this.call<{ diff: string; files: string[] }>("POST", `/sandboxes/${id}/diff`, {});
  }
  commit(id: string, message: string, author: { name: string; email: string }) {
    return this.call<{ sha: string }>("POST", `/sandboxes/${id}/commit`, { message, author });
  }
  applyPatch(id: string, patch: string) {
    return this.call<{ files: string[] }>("POST", `/sandboxes/${id}/patch`, { patch });
  }
  push(id: string, remoteUrl: string, token: string) {
    return this.call<{ branch: string; sha: string }>("POST", `/sandboxes/${id}/push`, { remoteUrl, token });
  }
  destroy(id: string) {
    return this.call<void>("DELETE", `/sandboxes/${id}`);
  }
  list() {
    return this.call<SandboxInfo[]>("GET", "/sandboxes");
  }
  async health(): Promise<{ ok: boolean; driver: string; isolation: string; sandboxes: number }> {
    const res = await fetch(`${this.baseUrl}/healthz`, { signal: AbortSignal.timeout(5000) });
    return (await res.json()) as { ok: boolean; driver: string; isolation: string; sandboxes: number };
  }
}
