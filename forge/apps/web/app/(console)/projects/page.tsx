"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { roleAtLeast, useMe } from "@/components/shell";
import { Badge, Card, DataTable, ErrorBanner, Field, Meter, PageHead, Toggle } from "@/components/ui";
import { api } from "@/lib/api";
import { usd, when } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import type { Project } from "@/lib/types";

export default function ProjectsPage() {
  const me = useMe();
  const projects = useApi<Project[]>("/projects", {
    live: (e) => e.eventType.startsWith("project.") || e.eventType === "workflow.completed",
  });
  return (
    <>
      <PageHead
        title="Projects"
        action={
          roleAtLeast(me.user.role, "engineer") && (
            <Toggle label="Connect a repository" buttonClass="primary">
              {(close) => <NewProject close={close} />}
            </Toggle>
          )
        }
      >
        Each project is one repository with its own budget, risk tier, data classification and sensitive
        paths.
      </PageHead>
      <ErrorBanner error={projects.error} />
      <Card>
        <DataTable
          rows={projects.data ?? []}
          rowKey={(p) => p.id}
          empty="No projects you can see yet."
          columns={[
            {
              key: "n",
              label: "Project",
              render: (p) => (
                <>
                  <Link href={`/projects/${p.id}`}>{p.name}</Link>
                  <div className="faint mono">
                    {p.repositoryFullName ?? p.repositoryUrl ?? "no repository"}
                  </div>
                </>
              ),
            },
            {
              key: "s",
              label: "Stack",
              render: (p) =>
                p.profile.frameworks?.length ? p.profile.frameworks.join(", ") : p.runtimeStack.join(", "),
            },
            { key: "r", label: "Risk tier", render: (p) => <Badge status={p.riskTier} /> },
            { key: "c", label: "Data", render: (p) => p.dataClassification },
            { key: "o", label: "Open tasks", num: true, render: (p) => p.openTasks ?? 0 },
            {
              key: "b",
              label: "Month spend",
              render: (p) => (
                <div style={{ minWidth: 140 }}>
                  <div className="small">
                    {usd(p.monthSpendUsd)} of {usd(p.monthlyBudgetUsd, 0)}
                  </div>
                  <Meter value={Number(p.monthSpendUsd)} max={Number(p.monthlyBudgetUsd)} />
                </div>
              ),
            },
            { key: "w", label: "Created", render: (p) => when(p.createdAt) },
          ]}
        />
      </Card>
    </>
  );
}

function NewProject({ close }: { close: () => void }) {
  const router = useRouter();
  const [f, setF] = useState({
    name: "",
    slug: "",
    repositoryFullName: "",
    repositoryUrl: "",
    defaultBranch: "main",
    riskTier: "moderate",
    monthlyBudgetUsd: 100,
    dataClassification: "confidential",
    testCommand: "",
    sensitivePaths: "",
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: k === "monthlyBudgetUsd" ? Number(e.target.value) : e.target.value });
  const create = useAction(async () => {
    const p = await api.post<Project>("/projects", {
      name: f.name,
      slug:
        f.slug ||
        f.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-|-$/g, ""),
      ...(f.repositoryFullName ? { repositoryFullName: f.repositoryFullName } : {}),
      ...(f.repositoryUrl ? { repositoryUrl: f.repositoryUrl } : {}),
      defaultBranch: f.defaultBranch,
      riskTier: f.riskTier,
      monthlyBudgetUsd: f.monthlyBudgetUsd,
      dataClassification: f.dataClassification,
      ...(f.testCommand ? { testCommand: f.testCommand } : {}),
      sensitivePaths: f.sensitivePaths
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    });
    router.push(`/projects/${p.id}`);
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    void create.run();
  }
  return (
    <div
      className="card"
      style={{
        position: "absolute",
        right: 24,
        zIndex: 10,
        width: 560,
        boxShadow: "0 6px 24px rgba(0,0,0,0.12)",
      }}
    >
      <form className="form" onSubmit={submit}>
        <h2>Connect a repository</h2>
        <ErrorBanner error={create.error} />
        <div className="two">
          <Field label="Name">
            <input value={f.name} onChange={set("name")} required minLength={2} />
          </Field>
          <Field label="Slug" hint="Lowercase letters, digits and hyphens">
            <input
              value={f.slug}
              onChange={set("slug")}
              pattern="[a-z0-9][a-z0-9-]*"
              placeholder="derived from name"
            />
          </Field>
        </div>
        <div className="two">
          <Field label="GitHub repository" hint="owner/name, uses the GitHub App">
            <input
              value={f.repositoryFullName}
              onChange={set("repositoryFullName")}
              placeholder="acme/ledger"
            />
          </Field>
          <Field label="Or clone URL" hint="https only">
            <input value={f.repositoryUrl} onChange={set("repositoryUrl")} placeholder="https://..." />
          </Field>
        </div>
        <div className="three">
          <Field label="Risk tier">
            <select value={f.riskTier} onChange={set("riskTier")}>
              <option value="low">Low</option>
              <option value="moderate">Moderate</option>
              <option value="high">High</option>
              <option value="critical">Critical</option>
            </select>
          </Field>
          <Field label="Data classification" hint="Limits which providers may see it">
            <select value={f.dataClassification} onChange={set("dataClassification")}>
              <option value="public">Public</option>
              <option value="internal">Internal</option>
              <option value="confidential">Confidential</option>
              <option value="restricted">Restricted</option>
            </select>
          </Field>
          <Field label="Monthly budget (USD)">
            <input type="number" min={0} value={f.monthlyBudgetUsd} onChange={set("monthlyBudgetUsd")} />
          </Field>
        </div>
        <div className="two">
          <Field label="Test command" hint="Detected from the repository if empty">
            <input value={f.testCommand} onChange={set("testCommand")} placeholder="npm test" />
          </Field>
          <Field label="Sensitive paths" hint="Comma separated globs; changes there need approval">
            <input
              value={f.sensitivePaths}
              onChange={set("sensitivePaths")}
              placeholder="src/auth/**, migrations/**"
            />
          </Field>
        </div>
        <div className="row">
          <button className="primary" type="submit" disabled={create.busy}>
            Create project
          </button>
          <button type="button" onClick={close}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
