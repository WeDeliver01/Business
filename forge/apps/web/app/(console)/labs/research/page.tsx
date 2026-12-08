"use client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { roleAtLeast, useMe } from "@/components/shell";
import {
  Badge,
  Card,
  DataTable,
  Empty,
  ErrorBanner,
  Field,
  Gate,
  KV,
  PageHead,
  Toggle,
} from "@/components/ui";
import { api } from "@/lib/api";
import { humanise, pct, short, when } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import type { Project } from "@/lib/types";

interface Brief {
  id: string;
  projectId: string;
  question: string;
  scope: string;
  sourcesToInspect: string[];
  expectedOutput: string;
  confidenceStandard: string;
  status: string;
  conclusion: string | null;
  taskId: string | null;
  createdAt: string;
}
interface Source {
  id: string;
  title: string;
  publisher: string;
  url: string;
  publishedAt: string | null;
  retrievedAt: string;
  claimSupported: string;
  quality: string;
  limitations: string;
}
interface Finding {
  id: string;
  statement: string;
  kind: string;
  confidence: number;
  sourceIds: string[];
  contradicts: string[];
}

export default function ResearchPage() {
  const me = useMe();
  const briefs = useApi<Brief[]>("/research/briefs", {
    live: (e) => e.eventType.startsWith("research.") || e.eventType === "task.completed",
  });
  const projects = useApi<Project[]>("/projects");
  const [selected, setSelected] = useState<string | null>(null);
  const current = selected ?? briefs.data?.[0]?.id ?? null;
  const name = (id: string) => projects.data?.find((p) => p.id === id)?.name ?? short(id);
  return (
    <>
      <PageHead
        title="Research lab"
        action={
          roleAtLeast(me.user.role, "engineer") ? (
            <Toggle label="New brief" buttonClass="primary">
              {(close) => (
                <NewBrief
                  projects={projects.data ?? []}
                  close={close}
                  onSaved={(id) => {
                    briefs.reload();
                    setSelected(id);
                  }}
                />
              )}
            </Toggle>
          ) : undefined
        }
      >
        Research starts from a brief: the question, scope, sources and the confidence required. Every claim
        cites a source; facts, interpretations and assumptions are kept apart.
      </PageHead>
      <ErrorBanner error={briefs.error} />
      <div className="grid cols-3">
        <Card title="Briefs">
          <DataTable
            rows={briefs.data ?? []}
            rowKey={(b) => b.id}
            empty="No research briefs yet."
            columns={[
              {
                key: "q",
                label: "Question",
                render: (b) => (
                  <button
                    className="small"
                    style={{
                      border: "none",
                      background: b.id === current ? "var(--accent-soft)" : "none",
                      padding: 2,
                      color: "var(--accent)",
                      textAlign: "left",
                    }}
                    onClick={() => setSelected(b.id)}
                  >
                    {b.question}
                  </button>
                ),
              },
              { key: "s", label: "Status", render: (b) => <Badge status={b.status} /> },
              { key: "p", label: "Project", render: (b) => name(b.projectId) },
            ]}
          />
        </Card>
        <div className="span-2">
          {current ? (
            <BriefDetail key={current} id={current} onChanged={briefs.reload} />
          ) : (
            <Card>
              <Empty>Create a brief to start.</Empty>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function BriefDetail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const me = useMe();
  const b = useApi<Brief & { sources: Source[]; findings: Finding[] }>(`/research/briefs/${id}`);
  const run = useAction(async () => {
    await api.post(`/research/briefs/${id}/run`);
    b.reload();
    onChanged();
  });
  const [conclusion, setConclusion] = useState("");
  const conclude = useAction(async () => {
    await api.post(`/research/briefs/${id}/conclude`, { conclusion, remember: true });
    b.reload();
    onChanged();
  });
  return (
    <Gate {...b} what="Loading brief">
      {(d) => {
        const src = new Map(d.sources.map((s, i) => [s.id, i + 1]));
        return (
          <div className="stack">
            <Card
              title={d.question}
              hint={`Created ${when(d.createdAt)}`}
              action={<Badge status={d.status} />}
            >
              <KV
                items={[
                  ["Scope", d.scope || "unspecified"],
                  ["Sources to inspect", d.sourcesToInspect.join(", ") || "primary sources"],
                  ["Expected output", d.expectedOutput],
                  ["Confidence standard", humanise(d.confidenceStandard)],
                  [
                    "Task",
                    d.taskId ? (
                      <Link key="t" href={`/tasks/${d.taskId}`}>
                        {short(d.taskId)}
                      </Link>
                    ) : (
                      "not run"
                    ),
                  ],
                ]}
              />
              {d.status !== "concluded" && roleAtLeast(me.user.role, "engineer") && !d.taskId && (
                <div style={{ marginTop: 10 }}>
                  <ErrorBanner error={run.error} />
                  <button className="primary" disabled={run.busy} onClick={() => void run.run()}>
                    Hand to the Research Analyst
                  </button>
                </div>
              )}
            </Card>
            <Card
              title={`Sources (${d.sources.length})`}
              action={
                roleAtLeast(me.user.role, "engineer") && d.status !== "concluded" ? (
                  <Toggle label="Add source" buttonClass="small">
                    {(close) => <AddSource briefId={id} close={close} onSaved={b.reload} />}
                  </Toggle>
                ) : undefined
              }
            >
              <DataTable
                rows={d.sources}
                rowKey={(s) => s.id}
                empty="No sources yet."
                columns={[
                  { key: "n", label: "#", num: true, render: (s) => src.get(s.id) },
                  {
                    key: "t",
                    label: "Source",
                    render: (s) => (
                      <>
                        <a href={s.url} target="_blank" rel="noreferrer noopener">
                          {s.title}
                        </a>
                        <div className="faint">
                          {s.publisher} · retrieved {when(s.retrievedAt)}
                          {s.publishedAt ? ` · published ${s.publishedAt}` : ""}
                        </div>
                      </>
                    ),
                  },
                  { key: "c", label: "Supports", render: (s) => s.claimSupported },
                  {
                    key: "q",
                    label: "Quality",
                    render: (s) => (
                      <Badge
                        tone={
                          s.quality === "primary" ? "good" : s.quality === "secondary" ? "info" : "warning"
                        }
                        label={humanise(s.quality)}
                      />
                    ),
                  },
                  {
                    key: "l",
                    label: "Limitations",
                    render: (s) => <span className="small muted">{s.limitations}</span>,
                  },
                ]}
              />
            </Card>
            <Card
              title={`Findings (${d.findings.length})`}
              action={
                roleAtLeast(me.user.role, "engineer") && d.status !== "concluded" ? (
                  <Toggle label="Add finding" buttonClass="small">
                    {(close) => (
                      <AddFinding briefId={id} sources={d.sources} close={close} onSaved={b.reload} />
                    )}
                  </Toggle>
                ) : undefined
              }
            >
              {d.findings.length === 0 ? (
                <Empty>No findings yet.</Empty>
              ) : (
                <ul className="list-plain">
                  {d.findings.map((f) => (
                    <li key={f.id} style={{ marginBottom: 6 }}>
                      <Badge
                        tone={f.kind === "fact" ? "good" : f.kind === "assumption" ? "warning" : "info"}
                        label={humanise(f.kind)}
                      />{" "}
                      {f.statement}{" "}
                      <span className="faint">
                        confidence {pct(f.confidence)}
                        {f.sourceIds.length
                          ? ` · sources ${f.sourceIds.map((s) => `[${src.get(s) ?? "?"}]`).join(" ")}`
                          : " · no source"}
                        {f.contradicts.length ? " · contradicts another finding" : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
            <Card title="Conclusion">
              {d.conclusion ? (
                <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{d.conclusion}</p>
              ) : roleAtLeast(me.user.role, "reviewer") ? (
                <div className="form">
                  <ErrorBanner error={conclude.error} />
                  <textarea
                    value={conclusion}
                    onChange={(e) => setConclusion(e.target.value)}
                    placeholder="The answer, the confidence, and what would change it"
                  />
                  <div className="row">
                    <button
                      className="primary"
                      disabled={conclude.busy || conclusion.length < 10}
                      onClick={() => void conclude.run()}
                    >
                      Conclude and remember
                    </button>
                    <span className="faint">Stored in memory as verified only if the brief has sources.</span>
                  </div>
                </div>
              ) : (
                <Empty>Not concluded.</Empty>
              )}
            </Card>
          </div>
        );
      }}
    </Gate>
  );
}

function NewBrief({
  projects,
  close,
  onSaved,
}: {
  projects: Project[];
  close: () => void;
  onSaved: (id: string) => void;
}) {
  const [f, setF] = useState({
    projectId: projects[0]?.id ?? "",
    question: "",
    scope: "",
    sources: "",
    expectedOutput: "Findings with evidence and a recommendation",
    confidenceStandard: "medium",
  });
  const save = useAction(async () => {
    const b = await api.post<Brief>("/research/briefs", {
      projectId: f.projectId,
      question: f.question,
      scope: f.scope,
      sourcesToInspect: f.sources
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      expectedOutput: f.expectedOutput,
      confidenceStandard: f.confidenceStandard,
    });
    onSaved(b.id);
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
        width: 540,
        boxShadow: "0 6px 24px rgba(0,0,0,0.12)",
      }}
    >
      <form className="form" onSubmit={submit}>
        <h2>New research brief</h2>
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
        <Field label="Question">
          <textarea
            value={f.question}
            onChange={(e) => setF({ ...f, question: e.target.value })}
            required
            minLength={10}
          />
        </Field>
        <Field label="Scope">
          <input value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })} />
        </Field>
        <Field label="Sources to inspect" hint="Comma separated">
          <input value={f.sources} onChange={(e) => setF({ ...f, sources: e.target.value })} />
        </Field>
        <div className="two">
          <Field label="Expected output">
            <input
              value={f.expectedOutput}
              onChange={(e) => setF({ ...f, expectedOutput: e.target.value })}
            />
          </Field>
          <Field label="Confidence standard">
            <select
              value={f.confidenceStandard}
              onChange={(e) => setF({ ...f, confidenceStandard: e.target.value })}
            >
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
          </Field>
        </div>
        <div className="row">
          <button className="primary" disabled={save.busy}>
            Create brief
          </button>
          <button type="button" onClick={close}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}

function AddSource({ briefId, close, onSaved }: { briefId: string; close: () => void; onSaved: () => void }) {
  const [f, setF] = useState({
    title: "",
    publisher: "",
    url: "",
    publishedAt: "",
    claimSupported: "",
    quality: "primary",
    limitations: "",
  });
  const save = useAction(async () => {
    await api.post(`/research/briefs/${briefId}/sources`, { ...f, publishedAt: f.publishedAt || undefined });
    onSaved();
    close();
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    void save.run();
  }
  return (
    <form className="form" onSubmit={submit} style={{ width: 420 }}>
      <ErrorBanner error={save.error} />
      <div className="two">
        <input
          placeholder="Title"
          value={f.title}
          onChange={(e) => setF({ ...f, title: e.target.value })}
          required
        />
        <input
          placeholder="Publisher"
          value={f.publisher}
          onChange={(e) => setF({ ...f, publisher: e.target.value })}
        />
      </div>
      <input
        placeholder="https://..."
        type="url"
        value={f.url}
        onChange={(e) => setF({ ...f, url: e.target.value })}
        required
      />
      <input
        placeholder="Claim it supports"
        value={f.claimSupported}
        onChange={(e) => setF({ ...f, claimSupported: e.target.value })}
        required
      />
      <div className="two">
        <select value={f.quality} onChange={(e) => setF({ ...f, quality: e.target.value })}>
          <option value="primary">Primary</option>
          <option value="secondary">Secondary</option>
          <option value="unverified">Unverified</option>
        </select>
        <input
          placeholder="Published (optional)"
          value={f.publishedAt}
          onChange={(e) => setF({ ...f, publishedAt: e.target.value })}
        />
      </div>
      <input
        placeholder="Limitations"
        value={f.limitations}
        onChange={(e) => setF({ ...f, limitations: e.target.value })}
      />
      <div className="row">
        <button className="primary small" disabled={save.busy}>
          Add
        </button>
        <button type="button" className="small" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function AddFinding({
  briefId,
  sources,
  close,
  onSaved,
}: {
  briefId: string;
  sources: Source[];
  close: () => void;
  onSaved: () => void;
}) {
  const [f, setF] = useState({ statement: "", kind: "fact", confidence: 0.7, sourceIds: [] as string[] });
  const save = useAction(async () => {
    await api.post(`/research/briefs/${briefId}/findings`, f);
    onSaved();
    close();
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    void save.run();
  }
  return (
    <form className="form" onSubmit={submit} style={{ width: 420 }}>
      <ErrorBanner error={save.error} />
      <textarea
        placeholder="Statement"
        value={f.statement}
        onChange={(e) => setF({ ...f, statement: e.target.value })}
        required
      />
      <div className="two">
        <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
          <option value="fact">Fact</option>
          <option value="interpretation">Interpretation</option>
          <option value="assumption">Assumption</option>
          <option value="recommendation">Recommendation</option>
        </select>
        <input
          type="number"
          min={0}
          max={1}
          step={0.05}
          value={f.confidence}
          onChange={(e) => setF({ ...f, confidence: Number(e.target.value) })}
          aria-label="Confidence"
        />
      </div>
      <div className="row">
        {sources.map((s, i) => (
          <label key={s.id} className="row small">
            <input
              type="checkbox"
              checked={f.sourceIds.includes(s.id)}
              onChange={(e) =>
                setF({
                  ...f,
                  sourceIds: e.target.checked
                    ? [...f.sourceIds, s.id]
                    : f.sourceIds.filter((x) => x !== s.id),
                })
              }
            />
            [{i + 1}] {s.title.slice(0, 30)}
          </label>
        ))}
      </div>
      <div className="row">
        <button className="primary small" disabled={save.busy}>
          Add
        </button>
        <button type="button" className="small" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}
