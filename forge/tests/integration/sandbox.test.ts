import { execFileSync } from "node:child_process";
import { mkdtempSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createSandboxServer,
  DockerDriver,
  ProcessDriver,
  SandboxClient,
  SandboxController,
  SandboxError,
} from "@forge/sandbox";
import { createFixtureRepo } from "./repo-fixture.js";

const SECRET = "x".repeat(40);
let repo: { path: string; sha: string };
let server: Server;
let client: SandboxClient;
const dockerAvailable = (() => {
  try {
    execFileSync("docker", ["image", "inspect", "forge-sandbox:latest"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
})();

const baseReq = () => ({
  tenantId: "t",
  projectId: "p",
  taskId: "task",
  repository: { url: repo.path, commitSha: repo.sha, ref: "HEAD" },
  branch: "forge/task-1",
  allowedCommands: ["node --test", "npm test", "node -e"],
});

beforeAll(async () => {
  repo = createFixtureRepo();
  const controller = new SandboxController(mkdtempSync(join(tmpdir(), "forge-sbx-")), new ProcessDriver());
  await controller.load();
  server = createSandboxServer(controller, SECRET);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  client = new SandboxClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, SECRET);
});
afterAll(() => server?.close());

describe("sandbox controller over HTTP", () => {
  it("rejects unsigned requests", async () => {
    const bad = new SandboxClient(client["baseUrl"], "y".repeat(40));
    await expect(bad.list()).rejects.toThrow();
  });

  it("checks out a pinned commit on a task branch and edits only the workspace", async () => {
    const sbx = await client.create(baseReq());
    expect(sbx.commitSha).toBe(repo.sha);
    const files = await client.listFiles(sbx.id);
    expect(files.map((f) => f.path)).toContain("src/summary.js");
    const hits = await client.search(sbx.id, "filter\\(", { glob: "src/**" });
    expect(hits[0]).toMatchObject({ path: "src/summary.js", line: 5 });
    await client.writeFile(sbx.id, "src/new.js", "export const x = 1;\n");
    const d = await client.diff(sbx.id);
    expect(d.files).toEqual(["src/new.js"]);
    await expect(client.readFile(sbx.id, "../../etc/passwd")).rejects.toMatchObject({ code: "path_denied" });
    await expect(client.writeFile(sbx.id, ".git/hooks/pre-commit", "x")).rejects.toMatchObject({
      code: "path_denied",
    });
    const { sha } = await client.commit(sbx.id, "Add x", { name: "FORGE Agent", email: "agent@forge.local" });
    expect(sha).not.toBe(repo.sha);
    await client.destroy(sbx.id);
    await expect(client.info(sbx.id)).rejects.toMatchObject({ code: "not_found" });
  });

  it("runs only allowlisted commands and refuses chaining", async () => {
    const sbx = await client.create(baseReq());
    const ok = await client.exec(sbx.id, "node --test");
    expect(ok.exitCode).toBe(0);
    await expect(client.exec(sbx.id, "curl http://example.com")).rejects.toMatchObject({
      code: "command_denied",
    });
    await expect(client.exec(sbx.id, "node --test; cat /etc/passwd")).rejects.toMatchObject({
      code: "command_denied",
    });
    await expect(client.exec(sbx.id, "ls $(whoami)")).rejects.toMatchObject({ code: "command_denied" });
    await client.destroy(sbx.id);
  });

  it("applies a patch and refuses one that escapes", async () => {
    const sbx = await client.create(baseReq());
    const patch = [
      "diff --git a/src/auth/session.js b/src/auth/session.js",
      "--- a/src/auth/session.js",
      "+++ b/src/auth/session.js",
      "@@ -1,3 +1,3 @@",
      " export function validSession(token) {",
      "-  return typeof token === 'string' && token.length > 10;",
      "+  return typeof token === 'string' && token.length >= 32;",
      " }",
      "",
    ].join("\n");
    expect((await client.applyPatch(sbx.id, patch)).files).toEqual(["src/auth/session.js"]);
    await expect(client.applyPatch(sbx.id, "not a patch")).rejects.toMatchObject({ code: "invalid" });
    await client.destroy(sbx.id);
  });
});

describe("workspace confinement", () => {
  it("refuses a symlink pointing outside", async () => {
    const { Workspace } = await import("@forge/sandbox");
    const dir = mkdtempSync(join(tmpdir(), "forge-ws-"));
    symlinkSync("/etc", join(dir, "escape"));
    const ws = new Workspace(dir);
    await expect(ws.readFile("escape/hostname")).rejects.toBeInstanceOf(SandboxError);
  });

  // A mounted local repository is usually owned by another user than the controller (root in the
  // container image). Only testable with root, which can hand the fixture to another uid.
  it.skipIf(process.getuid?.() !== 0)("clones a local repository owned by another user", async () => {
    const { Workspace } = await import("@forge/sandbox");
    const repo = createFixtureRepo();
    execFileSync("chown", ["-R", "1000:1000", repo.path]);
    const ws = new Workspace(join(mkdtempSync(join(tmpdir(), "forge-ws-")), "repo"));
    const sha = await ws.clone(`file://${repo.path}`, "HEAD", undefined, "forge/test");
    expect(sha).toBe(repo.sha);
  });
});

describe.skipIf(!dockerAvailable)("docker driver isolation", () => {
  let docker: SandboxController;
  beforeAll(async () => {
    docker = new SandboxController(mkdtempSync(join(tmpdir(), "forge-dsbx-")), new DockerDriver());
    await docker.load();
  });

  it("runs tests in a container as a non-root user with no network", async () => {
    const sbx = await docker.create({
      ...baseReq(),
      allowedCommands: ["node"],
      image: "forge-sandbox:latest",
      network: "none",
      limits: {
        cpus: 1,
        memoryMb: 512,
        pids: 128,
        diskMb: 256,
        commandTimeoutMs: 60_000,
        maxOutputBytes: 200_000,
      },
    });
    const tests = await docker.exec(sbx.id, "node --test");
    expect(tests.exitCode).toBe(0);
    await docker.writeFile(sbx.id, "probe-uid.js", "console.log(process.getuid());\n");
    await docker.writeFile(
      sbx.id,
      "probe-net.js",
      "fetch('http://1.1.1.1').then(() => console.log('reached'), () => console.log('blocked'));\n",
    );
    await docker.writeFile(sbx.id, "probe-rootfs.cjs", "require('fs').writeFileSync('/etc/x', 'y');\n");
    expect((await docker.exec(sbx.id, "node probe-uid.js")).stdout.trim()).toBe("1000");
    expect((await docker.exec(sbx.id, "node probe-net.js")).stdout.trim()).toBe("blocked");
    expect((await docker.exec(sbx.id, "node probe-rootfs.cjs")).exitCode).not.toBe(0);
    await docker.destroy(sbx.id);
  });

  it("kills commands that exceed the time limit", async () => {
    const sbx = await docker.create({
      ...baseReq(),
      allowedCommands: ["node"],
      image: "forge-sandbox:latest",
      limits: {
        cpus: 1,
        memoryMb: 256,
        pids: 64,
        diskMb: 128,
        commandTimeoutMs: 2000,
        maxOutputBytes: 10_000,
      },
    });
    await docker.writeFile(sbx.id, "probe-sleep.js", "setTimeout(() => {}, 60000);\n");
    const r = await docker.exec(sbx.id, "node probe-sleep.js");
    expect(r.timedOut).toBe(true);
    await docker.destroy(sbx.id);
  });
});
