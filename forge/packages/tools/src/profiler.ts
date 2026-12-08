import type { SandboxApi } from "@forge/sandbox";

export interface RepositoryProfile {
  languages: Record<string, number>;
  frameworks: string[];
  packageManagers: string[];
  commands: { test?: string; lint?: string; build?: string; typecheck?: string };
  testFiles: string[];
  migrationDirs: string[];
  ciFiles: string[];
  envTemplates: string[];
  sensitivePaths: string[];
  dependencies: Array<{ name: string; version: string; manifest: string }>;
  modules: string[];
  fileCount: number;
  readmeExcerpt: string;
}

const LANG_BY_EXT: Record<string, string> = {
  ts: "TypeScript",
  tsx: "TypeScript",
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  go: "Go",
  py: "Python",
  rb: "Ruby",
  rs: "Rust",
  java: "Java",
  kt: "Kotlin",
  cs: "C#",
  php: "PHP",
  sql: "SQL",
  swift: "Swift",
};
const FRAMEWORK_DEPS: Record<string, string> = {
  next: "Next.js",
  react: "React",
  "@nestjs/core": "NestJS",
  express: "Express",
  fastify: "Fastify",
  vue: "Vue",
  svelte: "Svelte",
  "drizzle-orm": "Drizzle",
  prisma: "Prisma",
  "@temporalio/client": "Temporal",
  vitest: "Vitest",
  jest: "Jest",
  playwright: "Playwright",
  "@playwright/test": "Playwright",
  django: "Django",
  flask: "Flask",
  fastapi: "FastAPI",
  "github.com/go-chi/chi/v5": "chi",
  "github.com/gin-gonic/gin": "Gin",
};

/**
 * Builds a project's technical profile from the repository itself: file tree, manifests, CI and
 * README. It is deterministic and uses no model, so onboarding costs nothing and is reproducible.
 */
export async function profileRepository(sandbox: SandboxApi, sandboxId: string): Promise<RepositoryProfile> {
  const files = await sandbox.listFiles(sandboxId, { limit: 20_000 });
  const paths = files.map((f) => f.path);
  const languages: Record<string, number> = {};
  for (const p of paths) {
    const lang = LANG_BY_EXT[p.split(".").pop()?.toLowerCase() ?? ""];
    if (lang) languages[lang] = (languages[lang] ?? 0) + 1;
  }
  const read = async (p: string) => (await sandbox.readFile(sandboxId, p).catch(() => null))?.content ?? null;
  const frameworks = new Set<string>();
  const dependencies: RepositoryProfile["dependencies"] = [];
  const packageManagers = new Set<string>();
  const commands: RepositoryProfile["commands"] = {};

  for (const manifest of paths.filter((p) => p.endsWith("package.json")).slice(0, 50)) {
    const raw = await read(manifest);
    if (!raw) continue;
    try {
      const pkg = JSON.parse(raw) as {
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
        packageManager?: string;
      };
      const pm =
        pkg.packageManager?.split("@")[0] ??
        (paths.includes("pnpm-lock.yaml") ? "pnpm" : paths.includes("yarn.lock") ? "yarn" : "npm");
      packageManagers.add(pm);
      if (manifest === "package.json" && pkg.scripts) {
        const run = pm === "npm" ? "npm run" : pm;
        if (pkg.scripts.test) commands.test = pm === "npm" ? "npm test" : `${pm} test`;
        if (pkg.scripts.lint) commands.lint = `${run} lint`;
        if (pkg.scripts.build) commands.build = `${run} build`;
        if (pkg.scripts.typecheck) commands.typecheck = `${run} typecheck`;
      }
      for (const [name, version] of Object.entries({ ...pkg.dependencies, ...pkg.devDependencies })) {
        dependencies.push({ name, version, manifest });
        if (FRAMEWORK_DEPS[name]) frameworks.add(FRAMEWORK_DEPS[name]!);
      }
    } catch {
      /* malformed manifest: profile what we can */
    }
  }
  const gomod = paths.find((p) => p.endsWith("go.mod"));
  if (gomod) {
    packageManagers.add("go");
    commands.test ??= "go test ./...";
    const raw = (await read(gomod)) ?? "";
    for (const m of raw.matchAll(/^\s*([\w.\-/]+)\s+(v[\w.\-+]+)/gm)) {
      dependencies.push({ name: m[1]!, version: m[2]!, manifest: gomod });
      if (FRAMEWORK_DEPS[m[1]!]) frameworks.add(FRAMEWORK_DEPS[m[1]!]!);
    }
  }
  const pyManifest = paths.find((p) => p === "pyproject.toml" || p === "requirements.txt");
  if (pyManifest) {
    packageManagers.add("pip");
    commands.test ??= "pytest";
    const raw = ((await read(pyManifest)) ?? "").toLowerCase();
    for (const fw of ["django", "flask", "fastapi"])
      if (raw.includes(fw)) frameworks.add(FRAMEWORK_DEPS[fw]!);
  }
  const testFiles = paths.filter((p) =>
    /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[jt]sx?$|_test\.(go|py)$|^test_.*\.py$/.test(p),
  );
  const migrationDirs = [
    ...new Set(
      paths
        .filter((p) => /(^|\/)migrations?\//.test(p))
        .map((p) => p.slice(0, p.search(/migrations?\//) + p.match(/migrations?\//)![0].length)),
    ),
  ];
  const ciFiles = paths.filter(
    (p) => p.startsWith(".github/workflows/") || p === ".gitlab-ci.yml" || p.startsWith(".circleci/"),
  );
  const envTemplates = paths.filter((p) => /(^|\/)\.env\.(example|sample|template)$/.test(p));
  const sensitivePaths = [
    ...new Set(
      paths
        .filter((p) => /(^|\/)(auth|security|permissions?|billing|payments?)\//i.test(p))
        .map(
          (p) =>
            `${p.slice(0, p.search(/(auth|security|permissions?|billing|payments?)\//i))}${p.match(/(auth|security|permissions?|billing|payments?)\//i)![0]}**`,
        ),
    ),
    ...migrationDirs.map((d) => `${d}**`),
  ];
  const modules = [
    ...new Set(
      paths
        .filter((p) => p.includes("/"))
        .map((p) =>
          p
            .split("/")
            .slice(0, p.startsWith("packages/") || p.startsWith("apps/") || p.startsWith("services/") ? 2 : 1)
            .join("/"),
        ),
    ),
  ].slice(0, 100);
  const readme = paths.find((p) => /^readme(\.md)?$/i.test(p));
  return {
    languages,
    frameworks: [...frameworks].sort(),
    packageManagers: [...packageManagers],
    commands,
    testFiles: testFiles.slice(0, 500),
    migrationDirs,
    ciFiles,
    envTemplates,
    sensitivePaths,
    dependencies: dependencies.slice(0, 1000),
    modules,
    fileCount: paths.length,
    readmeExcerpt: readme ? ((await read(readme)) ?? "").slice(0, 3000) : "",
  };
}

/** Pairs test files with the source files they most likely cover, by name. */
export function inferTestTargets(
  paths: string[],
  testFiles: string[],
): Array<{ test: string; source: string }> {
  const sources = paths.filter((p) => !testFiles.includes(p) && /\.(ts|tsx|js|jsx|go|py)$/.test(p));
  const out: Array<{ test: string; source: string }> = [];
  for (const t of testFiles) {
    const base = t
      .split("/")
      .pop()!
      .replace(/\.(test|spec)\./, ".")
      .replace(/_test\./, ".")
      .replace(/^test_/, "");
    const match = sources.find((s) => s.split("/").pop() === base);
    if (match) out.push({ test: t, source: match });
  }
  return out;
}
