"use client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { roleAtLeast, useMe } from "@/components/shell";
import { Badge, Card, DataTable, ErrorBanner, Field, PageHead, Stat, Tabs, Toggle } from "@/components/ui";
import { api } from "@/lib/api";
import { duration, humanise, pct, short, when } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import type { Page, Project, ReviewFinding, TestRun } from "@/lib/types";

interface Defect {
  id: string;
  projectId: string;
  title: string;
  severity: string;
  confidence: number;
  status: string;
  reproductionSteps: string[];
  duplicateOf: string | null;
  regressionTestRef: string | null;
  fixTaskId: string | null;
  createdAt: string;
}

type TabKey = "runs" | "defects" | "findings";

export default function TestingLab() {
  const [tab, setTab] = useState<TabKey>("runs");
  const projects = useApi<Project[]>("/projects");
  const runs = useApi<Page<TestRun>>("/test-runs?limit=100", {
    live: (e) => e.eventType === "test.run.completed",
  });
  const defects = useApi<Defect[]>("/defects", { live: (e) => e.eventType.startsWith("defect.") });
  const findings = useApi<ReviewFinding[]>("/review-findings", {
    live: (e) => e.eventType === "review.completed",
  });
  const name = (id: string) => projects.data?.find((p) => p.id === id)?.name ?? short(id);
  const items = runs.data?.items ?? [];
  const passRate = items.length ? items.filter((r) => r.status === "passed").length / items.length : null;
  const open = (defects.data ?? []).filter((d) => ["open", "triaged", "in_progress"].includes(d.status));
  return (
    <>
      <PageHead title="Testing lab">
        Test results come from the runner inside the sandbox, parsed deterministically. Defects need
        reproduction steps; a defect is verified fixed only with a regression test reference.
      </PageHead>
      <div className="grid cols-4" style={{ marginBottom: 14 }}>
        <Stat label="Test runs" value={items.length} sub="Most recent 100" />
        <Stat
          label="Passing runs"
          value={pct(passRate)}
          sub={`${items.filter((r) => r.status !== "passed").length} not passing`}
        />
        <Stat
          label="Open defects"
          value={open.length}
          sub={`${open.filter((d) => ["high", "critical"].includes(d.severity)).length} high or critical`}
        />
        <Stat label="Review findings" value={(findings.data ?? []).length} sub="From independent reviewers" />
      </div>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "runs", label: "Test runs" },
          { key: "defects", label: "Defects" },
          { key: "findings", label: "Review findings" },
        ]}
      />
      <ErrorBanner error={runs.error ?? defects.error ?? findings.error} />
      {tab === "runs" && (
        <Card>
          <DataTable
            rows={items}
            rowKey={(r) => r.id}
            empty="No tests have run yet."
            columns={[
              { key: "w", label: "When", render: (r) => when(r.createdAt) },
              { key: "s", label: "Status", render: (r) => <Badge status={r.status} /> },
              { key: "p", label: "Project", render: (r) => name(r.projectId) },
              {
                key: "t",
                label: "Task",
                render: (r) => (r.taskId ? <Link href={`/tasks/${r.taskId}`}>{short(r.taskId)}</Link> : ""),
              },
              { key: "c", label: "Command", render: (r) => <span className="mono">{r.command}</span> },
              {
                key: "res",
                label: "Passed / failed / skipped",
                num: true,
                render: (r) => `${r.passed} / ${r.failed} / ${r.skipped}`,
              },
              { key: "d", label: "Duration", num: true, render: (r) => duration(r.durationMs) },
              {
                key: "sha",
                label: "Commit",
                render: (r) => <span className="mono">{r.commitSha.slice(0, 10)}</span>,
              },
            ]}
          />
        </Card>
      )}
      {tab === "defects" && (
        <Defects
          defects={defects.data ?? []}
          projects={projects.data ?? []}
          name={name}
          reload={defects.reload}
        />
      )}
      {tab === "findings" && (
        <Card>
          <DataTable
            rows={findings.data ?? []}
            rowKey={(f) => f.id}
            empty="No review findings."
            columns={[
              { key: "s", label: "Severity", render: (f) => <Badge status={f.severity} /> },
              {
                key: "l",
                label: "Location",
                render: (f) => (
                  <span className="mono">{f.file ? `${f.file}${f.line ? `:${f.line}` : ""}` : ""}</span>
                ),
              },
              { key: "m", label: "Finding", render: (f) => f.message },
              {
                key: "t",
                label: "Task",
                render: (f) => <Link href={`/tasks/${f.taskId}`}>{short(f.taskId)}</Link>,
              },
              { key: "w", label: "When", render: (f) => when(f.createdAt) },
            ]}
          />
        </Card>
      )}
    </>
  );
}

function Defects({
  defects,
  projects,
  name,
  reload,
}: {
  defects: Defect[];
  projects: Project[];
  name: (id: string) => string;
  reload: () => void;
}) {
  const me = useMe();
  const canEdit = roleAtLeast(me.user.role, "engineer");
  const update = useAction(async (id: string, status: string) => {
    const ref =
      status === "verified" ? window.prompt("Regression test reference (file and test name)") : undefined;
    if (status === "verified" && !ref) return;
    await api.patch(`/defects/${id}`, { status, ...(ref ? { regressionTestRef: ref } : {}) });
    reload();
  });
  return (
    <Card
      action={
        canEdit ? (
          <Toggle label="Report a defect" buttonClass="primary">
            {(close) => <NewDefect projects={projects} close={close} onSaved={reload} />}
          </Toggle>
        ) : undefined
      }
    >
      <ErrorBanner error={update.error} />
      <DataTable
        rows={defects}
        rowKey={(d) => d.id}
        empty="No defects recorded."
        columns={[
          {
            key: "t",
            label: "Defect",
            render: (d) => (
              <>
                {d.title}
                <div className="faint">{d.reproductionSteps.join(" → ")}</div>
              </>
            ),
          },
          { key: "s", label: "Severity", render: (d) => <Badge status={d.severity} /> },
          {
            key: "st",
            label: "Status",
            render: (d) => (
              <Badge
                status={
                  d.status === "verified"
                    ? "verified"
                    : d.status === "fixed"
                      ? "completed"
                      : d.status === "duplicate" || d.status === "wont_fix"
                        ? "cancelled"
                        : "open"
                }
                label={humanise(d.status)}
              />
            ),
          },
          { key: "c", label: "Confidence", num: true, render: (d) => pct(d.confidence) },
          { key: "p", label: "Project", render: (d) => name(d.projectId) },
          {
            key: "r",
            label: "Regression test",
            render: (d) => <span className="mono small">{d.regressionTestRef ?? ""}</span>,
          },
          { key: "w", label: "Reported", render: (d) => when(d.createdAt) },
          {
            key: "x",
            label: "",
            render: (d) =>
              canEdit ? (
                <select
                  value=""
                  onChange={(e) => e.target.value && void update.run(d.id, e.target.value)}
                  aria-label="Change status"
                  style={{ fontSize: 12 }}
                >
                  <option value="">Move to...</option>
                  {["triaged", "in_progress", "fixed", "verified", "wont_fix", "duplicate"]
                    .filter((s) => s !== d.status)
                    .map((s) => (
                      <option key={s} value={s}>
                        {humanise(s)}
                      </option>
                    ))}
                </select>
              ) : null,
          },
        ]}
      />
    </Card>
  );
}

function NewDefect({
  projects,
  close,
  onSaved,
}: {
  projects: Project[];
  close: () => void;
  onSaved: () => void;
}) {
  const [f, setF] = useState({
    projectId: projects[0]?.id ?? "",
    title: "",
    severity: "medium",
    confidence: 0.6,
    steps: "",
    affectedVersion: "",
  });
  const save = useAction(async () => {
    await api.post("/defects", {
      projectId: f.projectId,
      title: f.title,
      severity: f.severity,
      confidence: Number(f.confidence),
      reproductionSteps: f.steps
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean),
      affectedVersion: f.affectedVersion,
    });
    onSaved();
    close();
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    void save.run();
  }
  return (
    <div
      className="card"
      style={{
        position: "absolute",
        right: 24,
        zIndex: 10,
        width: 520,
        boxShadow: "0 6px 24px rgba(0,0,0,0.12)",
      }}
    >
      <form className="form" onSubmit={submit}>
        <h2>Report a defect</h2>
        <ErrorBanner error={save.error} />
        <Field label="Project">
          <select value={f.projectId} onChange={(e) => setF({ ...f, projectId: e.target.value })}>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Title">
          <input
            value={f.title}
            onChange={(e) => setF({ ...f, title: e.target.value })}
            required
            minLength={3}
          />
        </Field>
        <Field label="Reproduction steps" hint="One per line. Duplicates are detected by fingerprint.">
          <textarea value={f.steps} onChange={(e) => setF({ ...f, steps: e.target.value })} required />
        </Field>
        <div className="three">
          <Field label="Severity">
            <select value={f.severity} onChange={(e) => setF({ ...f, severity: e.target.value })}>
              {["low", "medium", "high", "critical"].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </Field>
          <Field label="Confidence">
            <input
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={f.confidence}
              onChange={(e) => setF({ ...f, confidence: Number(e.target.value) })}
            />
          </Field>
          <Field label="Affected version">
            <input
              value={f.affectedVersion}
              onChange={(e) => setF({ ...f, affectedVersion: e.target.value })}
            />
          </Field>
        </div>
        <div className="row">
          <button className="primary" disabled={save.busy}>
            Report
          </button>
          <button type="button" onClick={close}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
