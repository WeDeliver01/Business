import { z } from "zod";

export const SandboxLimits = z.object({
  cpus: z.number().positive().max(16).default(1),
  memoryMb: z.number().int().min(64).max(32768).default(1024),
  pids: z.number().int().min(16).max(4096).default(256),
  diskMb: z.number().int().min(16).max(65536).default(2048),
  commandTimeoutMs: z.number().int().min(1000).max(3_600_000).default(600_000),
  maxOutputBytes: z.number().int().min(1024).max(16_000_000).default(1_000_000),
});
export type SandboxLimits = z.infer<typeof SandboxLimits>;

export const CreateSandboxRequest = z.object({
  tenantId: z.string(),
  projectId: z.string(),
  taskId: z.string(),
  /** Clone source. Remote URLs need a short-lived token, injected only for the clone. */
  repository: z.object({
    url: z.string(),
    commitSha: z.string().optional(),
    ref: z.string().default("HEAD"),
    token: z.string().optional(),
  }),
  branch: z.string().regex(/^[\w./-]+$/),
  image: z.string().default("forge-sandbox:latest"),
  network: z.enum(["none", "egress"]).default("none"),
  /** Command prefixes the project allows, in addition to the built-in read-only set. */
  allowedCommands: z.array(z.string()).default([]),
  limits: SandboxLimits.default({
    cpus: 1,
    memoryMb: 1024,
    pids: 256,
    diskMb: 2048,
    commandTimeoutMs: 600_000,
    maxOutputBytes: 1_000_000,
  }),
});
export type CreateSandboxRequest = z.infer<typeof CreateSandboxRequest>;

export interface SandboxInfo {
  id: string;
  driver: string;
  image: string;
  commitSha: string;
  branch: string;
  network: "none" | "egress";
  limits: SandboxLimits;
  createdAt: string;
}

export interface ExecResult {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  truncated: boolean;
}

export interface FileEntry {
  path: string;
  size: number;
}

export interface SearchHit {
  path: string;
  line: number;
  text: string;
}

/** Everything an agent can do to a workspace, through the controller and nothing else. */
export interface SandboxApi {
  create(req: CreateSandboxRequest): Promise<SandboxInfo>;
  exec(id: string, command: string, opts?: { timeoutMs?: number }): Promise<ExecResult>;
  readFile(
    id: string,
    path: string,
    opts?: { startLine?: number; endLine?: number },
  ): Promise<{ path: string; content: string; totalLines: number }>;
  writeFile(id: string, path: string, content: string): Promise<{ path: string; bytes: number }>;
  listFiles(id: string, opts?: { prefix?: string; limit?: number }): Promise<FileEntry[]>;
  search(id: string, pattern: string, opts?: { glob?: string; limit?: number }): Promise<SearchHit[]>;
  diff(id: string): Promise<{ diff: string; files: string[] }>;
  commit(id: string, message: string, author: { name: string; email: string }): Promise<{ sha: string }>;
  applyPatch(id: string, patch: string): Promise<{ files: string[] }>;
  /** Pushes the task branch with a short-lived token that is used for this push only. */
  push(id: string, remoteUrl: string, token: string): Promise<{ branch: string; sha: string }>;
  destroy(id: string): Promise<void>;
  info(id: string): Promise<SandboxInfo>;
}

export class SandboxError extends Error {
  constructor(
    readonly code: "not_found" | "path_denied" | "command_denied" | "invalid" | "failed",
    message: string,
  ) {
    super(message);
  }
}
