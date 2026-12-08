import type { KnowledgeGraph } from "@forge/memory";
import type { RepositoryProfile } from "@forge/tools";

function base(path: string): string {
  const name = path.split("/").at(-1) ?? path;
  return name
    .replace(/\.(test|spec)(?=\.)/, "")
    .replace(/_test(?=\.)/, "")
    .replace(/^test_/, "");
}

/** The test files whose names point at a source file (summary.test.js tests summary.js). */
export function testsFor(file: string, testFiles: string[]): string[] {
  const b = base(file);
  return testFiles.filter((t) => t !== file && base(t) === b);
}

/**
 * Deterministic graph onboarding from the repository profile: project, repository, modules,
 * declared dependencies, test files and migration directories. Idempotent (nodes upsert by key).
 */
export async function syncProfileToGraph(
  graph: KnowledgeGraph,
  tenantId: string,
  project: { id: string; name: string; repository: string },
  profile: RepositoryProfile,
): Promise<void> {
  const pid = project.id;
  const projectNode = await graph.upsertNode(tenantId, pid, "Project", pid, project.name);
  const repo = await graph.upsertNode(tenantId, pid, "Repository", project.repository, project.repository, {
    languages: profile.languages,
    frameworks: profile.frameworks,
    fileCount: profile.fileCount,
  });
  await graph.link(tenantId, pid, projectNode, repo, "contains");
  for (const m of profile.modules.slice(0, 60)) {
    const n = await graph.upsertNode(tenantId, pid, "Service", m, m, { kind: "module" });
    await graph.link(tenantId, pid, repo, n, "contains");
  }
  for (const d of profile.dependencies.slice(0, 80)) {
    const n = await graph.upsertNode(tenantId, pid, "Package", d.name, `${d.name}@${d.version}`, {
      manifest: d.manifest,
    });
    await graph.link(tenantId, pid, repo, n, "depends_on");
  }
  for (const t of profile.testFiles.slice(0, 200)) {
    const n = await graph.upsertNode(tenantId, pid, "Test", t, t);
    await graph.link(tenantId, pid, repo, n, "tested_by");
  }
  for (const m of profile.migrationDirs) {
    const n = await graph.upsertNode(tenantId, pid, "Migration", m, m);
    await graph.link(tenantId, pid, repo, n, "contains");
  }
}

/** Records a delivered change: the pull request, the task behind it, the files it wrote and their tests. */
export async function recordDeliveryInGraph(
  graph: KnowledgeGraph,
  tenantId: string,
  projectId: string,
  delivery: {
    branch: string;
    url: string | null;
    taskId: string;
    taskTitle: string;
    files: string[];
    testFiles: string[];
  },
): Promise<void> {
  const pr = await graph.upsertNode(
    tenantId,
    projectId,
    "PullRequest",
    delivery.branch,
    delivery.url ?? delivery.branch,
    { url: delivery.url },
  );
  const task = await graph.upsertNode(tenantId, projectId, "Task", delivery.taskId, delivery.taskTitle);
  await graph.link(tenantId, projectId, pr, task, "introduced_by");
  const allTests = [
    ...new Set([
      ...delivery.testFiles,
      ...delivery.files.filter((f) => /(\.test\.|\.spec\.|_test\.|\/test_)/.test(f)),
    ]),
  ];
  for (const f of delivery.files) {
    const isTest = allTests.includes(f);
    const file = await graph.upsertNode(tenantId, projectId, isTest ? "Test" : "File", f, f);
    await graph.link(tenantId, projectId, pr, file, "writes");
    const module = f.includes("/")
      ? await graph.findNode(tenantId, projectId, "Service", f.split("/")[0]!)
      : null;
    if (module) await graph.link(tenantId, projectId, module.id, file, "contains");
    if (!isTest) {
      for (const t of testsFor(f, allTests)) {
        const tn = await graph.upsertNode(tenantId, projectId, "Test", t, t);
        await graph.link(tenantId, projectId, file, tn, "tested_by");
      }
    }
  }
}
