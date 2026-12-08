import { spawn } from "node:child_process";
import type { ExecResult, SandboxLimits } from "./types.js";

export interface ExecSpec {
  sandboxId: string;
  workspaceRoot: string;
  image: string;
  command: string;
  network: "none" | "egress";
  limits: SandboxLimits;
  timeoutMs: number;
}

export interface ExecutionDriver {
  readonly name: string;
  /** What isolation the driver gives, shown in the console next to every run. */
  readonly isolation: string;
  exec(spec: ExecSpec): Promise<ExecResult>;
  cleanup?(sandboxId: string): Promise<void>;
}

interface RawRun {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
}

function runProcess(
  cmd: string,
  args: string[],
  opts: { cwd?: string; env: NodeJS.ProcessEnv; timeoutMs: number; maxBytes: number; onTimeout?: () => void },
): Promise<RawRun> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let stdout = "";
    let stderr = "";
    let bytes = 0;
    let truncated = false;
    let timedOut = false;
    const take = (chunk: Buffer, which: "out" | "err") => {
      if (bytes >= opts.maxBytes) {
        truncated = true;
        return;
      }
      const room = opts.maxBytes - bytes;
      const s = chunk.subarray(0, room).toString("utf8");
      bytes += Math.min(chunk.length, room);
      if (chunk.length > room) truncated = true;
      if (which === "out") stdout += s;
      else stderr += s;
    };
    child.stdout.on("data", (c: Buffer) => take(c, "out"));
    child.stderr.on("data", (c: Buffer) => take(c, "err"));
    const timer = setTimeout(() => {
      timedOut = true;
      opts.onTimeout?.();
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, opts.timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: timedOut ? 124 : (code ?? 1), stdout, stderr, timedOut, truncated });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ exitCode: 127, stdout, stderr: `${stderr}${err.message}`, timedOut, truncated });
    });
  });
}

/**
 * Runs each command in a fresh container: non-root, read-only root filesystem, no capabilities,
 * no new privileges, CPU, memory and process limits, no network unless the sandbox asked for
 * egress, and only the workspace mounted. The Docker socket is never mounted into the container.
 */
export class DockerDriver implements ExecutionDriver {
  readonly name = "docker";
  readonly isolation =
    "container: non-root, read-only rootfs, no capabilities, resource limits, network none by default";

  constructor(private readonly opts: { dockerBin?: string; user?: string } = {}) {}

  dockerArgs(spec: ExecSpec, containerName: string): string[] {
    const l = spec.limits;
    return [
      "run",
      "--rm",
      "--name",
      containerName,
      "--label",
      `forge.sandbox=${spec.sandboxId}`,
      "--network",
      spec.network === "none" ? "none" : "bridge",
      "--read-only",
      "--tmpfs",
      `/tmp:rw,noexec,nosuid,size=${Math.min(l.diskMb, 1024)}m`,
      "--tmpfs",
      "/home/sandbox:rw,nosuid,size=256m",
      "--user",
      this.opts.user ?? "1000:1000",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--cpus",
      String(l.cpus),
      "--memory",
      `${l.memoryMb}m`,
      "--memory-swap",
      `${l.memoryMb}m`,
      "--pids-limit",
      String(l.pids),
      "-e",
      "HOME=/home/sandbox",
      "-e",
      "CI=true",
      "-v",
      `${spec.workspaceRoot}:/workspace:rw`,
      "-w",
      "/workspace",
      spec.image,
      "sh",
      "-c",
      spec.command,
    ];
  }

  async exec(spec: ExecSpec): Promise<ExecResult> {
    const started = Date.now();
    const name = `forge-${spec.sandboxId}-${Date.now().toString(36)}`
      .toLowerCase()
      .replace(/[^a-z0-9_.-]/g, "-");
    const bin = this.opts.dockerBin ?? "docker";
    const r = await runProcess(bin, this.dockerArgs(spec, name), {
      env: { PATH: process.env.PATH, DOCKER_HOST: process.env.DOCKER_HOST },
      timeoutMs: spec.timeoutMs,
      maxBytes: spec.limits.maxOutputBytes,
      onTimeout: () => {
        spawn(bin, ["kill", name], { stdio: "ignore" });
      },
    });
    return { command: spec.command, ...r, durationMs: Date.now() - started };
  }

  async cleanup(sandboxId: string): Promise<void> {
    const bin = this.opts.dockerBin ?? "docker";
    await runProcess(bin, ["ps", "-aq", "--filter", `label=forge.sandbox=${sandboxId}`], {
      env: { PATH: process.env.PATH },
      timeoutMs: 10_000,
      maxBytes: 100_000,
    }).then(async (r) => {
      const ids = r.stdout.split("\n").filter(Boolean);
      if (ids.length)
        await runProcess(bin, ["rm", "-f", ...ids], {
          env: { PATH: process.env.PATH },
          timeoutMs: 30_000,
          maxBytes: 100_000,
        });
    });
  }
}

/**
 * Development only: runs commands as host processes with a scrubbed environment, the workspace as
 * working directory, a timeout and ulimits. It is not an isolation boundary, says so in the
 * console, and the controller refuses it in production unless explicitly allowed.
 */
export class ProcessDriver implements ExecutionDriver {
  readonly name = "process";
  readonly isolation = "none: host process with scrubbed environment and ulimits (development only)";

  async exec(spec: ExecSpec): Promise<ExecResult> {
    const started = Date.now();
    const l = spec.limits;
    const wrapped = `ulimit -v ${l.memoryMb * 1024 * 4} 2>/dev/null; ulimit -u ${l.pids * 4} 2>/dev/null; ${spec.command}`;
    const r = await runProcess("sh", ["-c", wrapped], {
      cwd: spec.workspaceRoot,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: spec.workspaceRoot,
        CI: "true",
        LANG: "C.UTF-8",
      },
      timeoutMs: spec.timeoutMs,
      maxBytes: l.maxOutputBytes,
    });
    return { command: spec.command, ...r, durationMs: Date.now() - started };
  }
}
