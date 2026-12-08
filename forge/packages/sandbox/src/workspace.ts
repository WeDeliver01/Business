import { execFile } from "node:child_process";
import { mkdir, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { SandboxError, type FileEntry, type SearchHit } from "./types.js";

const run = promisify(execFile);

/** Git without hooks, credential helpers or user config: an untrusted repository cannot run code here. */
export async function git(cwd: string, args: string[], env: Record<string, string> = {}): Promise<string> {
  const { stdout } = await run(
    "git",
    [
      "-c",
      "safe.directory=*",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "credential.helper=",
      "-c",
      "protocol.file.allow=always",
      "-c",
      "advice.detachedHead=false",
      ...args,
    ],
    {
      cwd,
      env: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        HOME: cwd,
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_NOSYSTEM: "1",
        ...env,
      },
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  return stdout;
}

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  "vendor",
  "__pycache__",
  ".venv",
  "target",
  "coverage",
]);

/** A checked-out repository on the sandbox host. All paths are confined to its root. */
export class Workspace {
  constructor(readonly root: string) {}

  async resolvePath(path: string): Promise<string> {
    if (path.includes("\0")) throw new SandboxError("path_denied", "Invalid path");
    const target = resolve(this.root, path.replace(/^\/+/, ""));
    const rel = relative(this.root, target);
    if (rel.startsWith("..") || rel.split(sep)[0] === ".git")
      throw new SandboxError("path_denied", `Path is outside the workspace: ${path}`);
    // Follow symlinks for existing files and refuse any that leave the workspace.
    try {
      const real = await realpath(target);
      const realRoot = await realpath(this.root);
      if (real !== realRoot && !real.startsWith(realRoot + sep))
        throw new SandboxError("path_denied", `Path escapes the workspace: ${path}`);
    } catch (err) {
      if (err instanceof SandboxError) throw err;
    }
    return target;
  }

  async clone(
    url: string,
    ref: string,
    commitSha: string | undefined,
    branch: string,
    token?: string,
  ): Promise<string> {
    await mkdir(this.root, { recursive: true });
    const env: Record<string, string> = {};
    let cloneUrl = url;
    if (token && /^https:\/\//.test(url)) {
      // The token is used for this clone only and stripped from the remote afterwards.
      cloneUrl = url.replace(/^https:\/\//, `https://x-access-token:${encodeURIComponent(token)}@`);
    }
    let trustFile: string | null = null;
    if (url.startsWith("file://")) {
      // A local source owned by another user (a mounted volume) is refused by git's ownership
      // check, and the upload-pack it spawns only honours safe.directory from global config.
      // Trust exactly that source, for this clone only.
      const source = fileURLToPath(url);
      const quote = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
      trustFile = join(dirname(this.root), ".clone-gitconfig");
      await writeFile(
        trustFile,
        `[safe]\n\tdirectory = ${quote(source)}\n\tdirectory = ${quote(join(source, ".git"))}\n`,
      );
      env.GIT_CONFIG_GLOBAL = trustFile;
    }
    try {
      await git(dirname(this.root), ["clone", "--quiet", "--no-tags", cloneUrl, this.root], env);
    } finally {
      if (trustFile) await rm(trustFile, { force: true });
    }
    await git(this.root, ["remote", "set-url", "origin", url]);
    const target = commitSha ?? (await git(this.root, ["rev-parse", ref])).trim();
    await git(this.root, ["checkout", "--quiet", "-B", branch, target]);
    await git(this.root, ["config", "user.name", "FORGE"]);
    await git(this.root, ["config", "user.email", "forge@localhost"]);
    return (await git(this.root, ["rev-parse", "HEAD"])).trim();
  }

  async readFile(
    path: string,
    startLine?: number,
    endLine?: number,
  ): Promise<{ path: string; content: string; totalLines: number }> {
    const abs = await this.resolvePath(path);
    let text: string;
    try {
      const s = await stat(abs);
      if (s.size > 5_000_000) throw new SandboxError("invalid", "File is larger than 5 MB");
      text = await readFile(abs, "utf8");
    } catch (err) {
      if (err instanceof SandboxError) throw err;
      throw new SandboxError("not_found", `No such file: ${path}`);
    }
    const lines = text.split("\n");
    const from = Math.max(1, startLine ?? 1);
    const to = Math.min(lines.length, endLine ?? lines.length);
    return { path, content: lines.slice(from - 1, to).join("\n"), totalLines: lines.length };
  }

  async writeFile(path: string, content: string): Promise<{ path: string; bytes: number }> {
    if (content.length > 2_000_000) throw new SandboxError("invalid", "Content is larger than 2 MB");
    const abs = await this.resolvePath(path);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content, "utf8");
    return { path, bytes: Buffer.byteLength(content) };
  }

  async listFiles(prefix = "", limit = 2000): Promise<FileEntry[]> {
    const start = await this.resolvePath(prefix || ".");
    const out: FileEntry[] = [];
    const walk = async (dir: string): Promise<void> => {
      if (out.length >= limit) return;
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const e of entries) {
        if (out.length >= limit) return;
        const abs = join(dir, e.name);
        if (e.isDirectory()) {
          if (!IGNORED_DIRS.has(e.name)) await walk(abs);
        } else if (e.isFile()) {
          out.push({ path: relative(this.root, abs), size: (await stat(abs)).size });
        }
      }
    };
    await walk(start);
    return out;
  }

  async search(pattern: string, glob?: string, limit = 200): Promise<SearchHit[]> {
    let re: RegExp;
    try {
      re = new RegExp(pattern);
    } catch {
      throw new SandboxError("invalid", "Invalid search pattern");
    }
    const globRe = glob
      ? new RegExp(
          `^${glob
            .replace(/[.+^${}()|[\]\\]/g, "\\$&")
            .replace(/\*\*/g, "\u0000")
            .replace(/\*/g, "[^/]*")
            .replace(/\u0000/g, ".*")}$`,
        )
      : null;
    const hits: SearchHit[] = [];
    for (const f of await this.listFiles("", 20_000)) {
      if (hits.length >= limit) break;
      if (globRe && !globRe.test(f.path)) continue;
      if (f.size > 1_000_000) continue;
      const text = await readFile(join(this.root, f.path), "utf8").catch(() => "");
      if (text.includes("\0")) continue;
      const lines = text.split("\n");
      for (let i = 0; i < lines.length && hits.length < limit; i++) {
        if (re.test(lines[i]!)) hits.push({ path: f.path, line: i + 1, text: lines[i]!.slice(0, 400) });
      }
    }
    return hits;
  }

  async diff(): Promise<{ diff: string; files: string[] }> {
    await git(this.root, ["add", "--all", "--intent-to-add"]);
    const diff = await git(this.root, ["diff", "--no-color", "HEAD"]);
    const files = (await git(this.root, ["diff", "--name-only", "HEAD"])).split("\n").filter(Boolean);
    return { diff, files };
  }

  async commit(message: string, author: { name: string; email: string }): Promise<{ sha: string }> {
    await git(this.root, ["add", "--all"]);
    await git(this.root, [
      "-c",
      `user.name=${author.name}`,
      "-c",
      `user.email=${author.email}`,
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      message,
    ]);
    return { sha: (await git(this.root, ["rev-parse", "HEAD"])).trim() };
  }

  async applyPatch(patch: string): Promise<{ files: string[] }> {
    const file = join(this.root, ".git", "forge.patch");
    await writeFile(file, patch, "utf8");
    try {
      await git(this.root, ["apply", "--check", "--whitespace=nowarn", file]);
      const stats = await git(this.root, ["apply", "--numstat", file]);
      const files = stats
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split("\t")[2]!);
      for (const f of files) await this.resolvePath(f);
      await git(this.root, ["apply", "--whitespace=nowarn", file]);
      return { files };
    } catch (err) {
      if (err instanceof SandboxError) throw err;
      throw new SandboxError(
        "invalid",
        `Patch does not apply: ${(err as Error).message.split("\n").slice(-3).join(" ")}`,
      );
    } finally {
      await rm(file, { force: true });
    }
  }

  async push(remoteUrl: string, token: string): Promise<{ branch: string; sha: string }> {
    if (!/^https:\/\//.test(remoteUrl)) throw new SandboxError("invalid", "Pushes go to https remotes only");
    const branch = (await git(this.root, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
    const sha = (await git(this.root, ["rev-parse", "HEAD"])).trim();
    const authed = remoteUrl.replace(/^https:\/\//, `https://x-access-token:${encodeURIComponent(token)}@`);
    await git(this.root, ["push", "--quiet", authed, `HEAD:refs/heads/${branch}`]);
    return { branch, sha };
  }

  async destroy(): Promise<void> {
    await rm(this.root, { recursive: true, force: true });
  }
}
