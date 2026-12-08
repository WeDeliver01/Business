import { randomBytes } from "node:crypto";
import { chown, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { assertCommandAllowed } from "./commands.js";
import type { ExecutionDriver } from "./drivers.js";
import { Workspace } from "./workspace.js";
import {
  CreateSandboxRequest,
  SandboxError,
  type ExecResult,
  type SandboxApi,
  type SandboxInfo,
} from "./types.js";

interface SandboxRecord extends SandboxInfo {
  tenantId: string;
  projectId: string;
  taskId: string;
  allowedCommands: string[];
}

/**
 * Owns sandbox lifecycle on one host. It is the only component that touches workspaces; the
 * control plane and agents reach it through its authenticated HTTP API.
 */
export class SandboxController implements SandboxApi {
  private readonly records = new Map<string, SandboxRecord>();

  constructor(
    private readonly root: string,
    private readonly driver: ExecutionDriver,
  ) {}

  get driverName(): string {
    return this.driver.name;
  }

  get isolation(): string {
    return this.driver.isolation;
  }

  async load(): Promise<void> {
    await mkdir(this.root, { recursive: true });
    for (const name of await readdir(this.root)) {
      try {
        const meta = JSON.parse(
          await readFile(join(this.root, name, "sandbox.json"), "utf8"),
        ) as SandboxRecord;
        this.records.set(meta.id, meta);
      } catch {
        /* not a sandbox directory */
      }
    }
  }

  private ws(id: string): Workspace {
    return new Workspace(join(this.root, id, "repo"));
  }

  private rec(id: string): SandboxRecord {
    const r = this.records.get(id);
    if (!r) throw new SandboxError("not_found", `No sandbox ${id}`);
    return r;
  }

  async create(input: CreateSandboxRequest): Promise<SandboxInfo> {
    const req = CreateSandboxRequest.parse(input);
    const id = `sbx_${randomBytes(8).toString("hex")}`;
    const ws = this.ws(id);
    let sha: string;
    try {
      sha = await ws.clone(
        req.repository.url,
        req.repository.ref,
        req.repository.commitSha,
        req.branch,
        req.repository.token,
      );
    } catch (err) {
      await ws.destroy();
      throw new SandboxError("failed", `Checkout failed: ${(err as Error).message.split("\n")[0]}`);
    }
    const record: SandboxRecord = {
      id,
      driver: this.driver.name,
      image: req.image,
      commitSha: sha,
      branch: req.branch,
      network: req.network,
      limits: req.limits,
      createdAt: new Date().toISOString(),
      tenantId: req.tenantId,
      projectId: req.projectId,
      taskId: req.taskId,
      allowedCommands: req.allowedCommands,
    };
    await writeFile(join(this.root, id, "sandbox.json"), JSON.stringify(record));
    // Containers run as uid 1000; when the controller runs as root, hand the workspace to that user.
    if (process.getuid?.() === 0 && this.driver.name === "docker") await chownRecursive(ws.root, 1000, 1000);
    this.records.set(id, record);
    return this.publicInfo(record);
  }

  private publicInfo(r: SandboxRecord): SandboxInfo {
    return {
      id: r.id,
      driver: r.driver,
      image: r.image,
      commitSha: r.commitSha,
      branch: r.branch,
      network: r.network,
      limits: r.limits,
      createdAt: r.createdAt,
    };
  }

  async info(id: string): Promise<SandboxInfo> {
    return this.publicInfo(this.rec(id));
  }

  async exec(id: string, command: string, opts: { timeoutMs?: number } = {}): Promise<ExecResult> {
    const r = this.rec(id);
    assertCommandAllowed(command, r.allowedCommands);
    return this.driver.exec({
      sandboxId: id,
      workspaceRoot: this.ws(id).root,
      image: r.image,
      command,
      network: r.network,
      limits: r.limits,
      timeoutMs: Math.min(opts.timeoutMs ?? r.limits.commandTimeoutMs, r.limits.commandTimeoutMs),
    });
  }

  readFile(id: string, path: string, opts: { startLine?: number; endLine?: number } = {}) {
    this.rec(id);
    return this.ws(id).readFile(path, opts.startLine, opts.endLine);
  }

  writeFile(id: string, path: string, content: string) {
    this.rec(id);
    return this.ws(id).writeFile(path, content);
  }

  listFiles(id: string, opts: { prefix?: string; limit?: number } = {}) {
    this.rec(id);
    return this.ws(id).listFiles(opts.prefix, opts.limit);
  }

  search(id: string, pattern: string, opts: { glob?: string; limit?: number } = {}) {
    this.rec(id);
    return this.ws(id).search(pattern, opts.glob, opts.limit);
  }

  diff(id: string) {
    this.rec(id);
    return this.ws(id).diff();
  }

  commit(id: string, message: string, author: { name: string; email: string }) {
    this.rec(id);
    return this.ws(id).commit(message, author);
  }

  applyPatch(id: string, patch: string) {
    this.rec(id);
    return this.ws(id).applyPatch(patch);
  }

  push(id: string, remoteUrl: string, token: string) {
    this.rec(id);
    return this.ws(id).push(remoteUrl, token);
  }

  async destroy(id: string): Promise<void> {
    if (!this.records.has(id)) return;
    await this.driver.cleanup?.(id);
    await new Workspace(join(this.root, id)).destroy();
    this.records.delete(id);
  }

  list(): SandboxInfo[] {
    return [...this.records.values()].map((r) => this.publicInfo(r));
  }
}

async function chownRecursive(dir: string, uid: number, gid: number): Promise<void> {
  await chown(dir, uid, gid);
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) await chownRecursive(p, uid, gid);
    else await chown(p, uid, gid).catch(() => undefined);
  }
}
