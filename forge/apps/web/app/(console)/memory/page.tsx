"use client";
import { useState, type FormEvent } from "react";
import { roleAtLeast, useMe } from "@/components/shell";
import { Badge, Card, ErrorBanner, Field, PageHead, Toggle } from "@/components/ui";
import { api } from "@/lib/api";
import { humanise, pct, when } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import type { MemoryRecord, Project } from "@/lib/types";

const CLASSES = ["project", "technical", "procedural", "episodic", "experimental", "working"];

export default function MemoryPage() {
  const me = useMe();
  const projects = useApi<Project[]>("/projects");
  const [projectId, setProjectId] = useState("");
  const [memoryClass, setMemoryClass] = useState("");
  const [status, setStatus] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<MemoryRecord[] | null>(null);
  const pid = projectId || projects.data?.[0]?.id || "";
  const qs = new URLSearchParams({
    ...(pid ? { projectId: pid } : {}),
    ...(memoryClass ? { memoryClass } : {}),
    ...(status ? { status } : {}),
    limit: "100",
  }).toString();
  const list = useApi<MemoryRecord[]>(pid ? `/memory?${qs}` : null, {
    live: (e) => e.eventType.startsWith("memory."),
  });
  const search = useAction(async () => {
    setResults(
      await api.post<MemoryRecord[]>("/memory/search", {
        projectId: pid,
        query,
        includeHypotheses: true,
        maxRecords: 20,
      }),
    );
  });
  function onSearch(e: FormEvent) {
    e.preventDefault();
    if (query.trim().length < 2) {
      setResults(null);
      return;
    }
    void search.run();
  }
  const rows = results ?? list.data ?? [];
  return (
    <>
      <PageHead
        title="Collective memory"
        action={
          roleAtLeast(me.user.role, "engineer") && pid ? (
            <Toggle label="Record knowledge" buttonClass="primary">
              {(close) => <NewMemory projectId={pid} close={close} onSaved={list.reload} />}
            </Toggle>
          ) : undefined
        }
      >
        What the organisation has learned, with sources and confidence. Agents can only propose hypotheses; a
        person verifies them with evidence. Stale records are flagged, not trusted.
      </PageHead>
      <div className="row" style={{ marginBottom: 12 }}>
        <select
          value={pid}
          onChange={(e) => {
            setProjectId(e.target.value);
            setResults(null);
          }}
          aria-label="Project"
        >
          {(projects.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select value={memoryClass} onChange={(e) => setMemoryClass(e.target.value)} aria-label="Class">
          <option value="">All classes</option>
          {CLASSES.map((c) => (
            <option key={c} value={c}>
              {humanise(c)}
            </option>
          ))}
        </select>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">Any status</option>
          <option value="verified">Verified</option>
          <option value="hypothesis">Hypothesis</option>
          <option value="superseded">Superseded</option>
        </select>
        <form className="row" onSubmit={onSearch} style={{ marginLeft: "auto" }}>
          <input
            placeholder="Search by meaning"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={{ width: 260 }}
          />
          <button disabled={search.busy}>Search</button>
          {results && (
            <button
              type="button"
              onClick={() => {
                setResults(null);
                setQuery("");
              }}
            >
              Clear
            </button>
          )}
        </form>
      </div>
      <ErrorBanner error={list.error ?? search.error} />
      {results && <p className="faint">Ranked by relevance, confidence and freshness.</p>}
      <div className="grid cols-2">
        {rows.length === 0 && (
          <Card>
            <div className="empty">Nothing recorded{results ? " matches" : ""}.</div>
          </Card>
        )}
        {rows.map((m) => (
          <MemoryCard key={m.id} m={m} onChanged={list.reload} />
        ))}
      </div>
    </>
  );
}

function MemoryCard({ m, onChanged }: { m: MemoryRecord & { score?: number }; onChanged: () => void }) {
  const me = useMe();
  const [ref, setRef] = useState("");
  const verify = useAction(async () => {
    await api.post(`/memory/${m.id}/verify`, { evidence: [{ kind: "human-review", ref }] });
    onChanged();
  });
  return (
    <Card
      title={m.title}
      hint={`${humanise(m.memoryClass)} · ${m.dataClassification} · updated ${when(m.updatedAt)}${m.score != null ? ` · score ${m.score.toFixed(2)}` : ""}`}
      action={
        <div className="row">
          {m.stale && <Badge status="stale" label="Stale" />}
          <Badge status={m.status} />
        </div>
      }
    >
      <p style={{ marginTop: 0, whiteSpace: "pre-wrap" }}>
        {m.content.length > 600 ? `${m.content.slice(0, 600)}...` : m.content}
      </p>
      <div className="faint">
        Confidence {pct(m.confidence)} · sources:{" "}
        {m.sources.length ? m.sources.map((s) => `${s.kind}:${s.ref}`).join(", ") : "none"}
        {m.tags.length > 0 && ` · ${m.tags.join(", ")}`}
      </div>
      {m.status === "hypothesis" && roleAtLeast(me.user.role, "reviewer") && (
        <div className="row" style={{ marginTop: 10 }}>
          <ErrorBanner error={verify.error} />
          <input
            placeholder="Evidence (file, test, link)"
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            style={{ flex: 1 }}
          />
          <button disabled={verify.busy || !ref.trim()} onClick={() => void verify.run()}>
            Verify
          </button>
        </div>
      )}
    </Card>
  );
}

function NewMemory({
  projectId,
  close,
  onSaved,
}: {
  projectId: string;
  close: () => void;
  onSaved: () => void;
}) {
  const [f, setF] = useState({
    title: "",
    content: "",
    memoryClass: "technical",
    status: "hypothesis",
    confidence: 0.7,
    source: "",
    tags: "",
  });
  const save = useAction(async () => {
    await api.post("/memory", {
      projectId,
      title: f.title,
      content: f.content,
      memoryClass: f.memoryClass,
      status: f.status,
      confidence: Number(f.confidence),
      sources: f.source ? [{ kind: "reference", ref: f.source }] : [],
      tags: f.tags
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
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
        <h2>Record knowledge</h2>
        <ErrorBanner error={save.error} />
        <Field label="Title">
          <input
            value={f.title}
            onChange={(e) => setF({ ...f, title: e.target.value })}
            required
            minLength={3}
          />
        </Field>
        <Field label="Content">
          <textarea value={f.content} onChange={(e) => setF({ ...f, content: e.target.value })} required />
        </Field>
        <div className="three">
          <Field label="Class">
            <select value={f.memoryClass} onChange={(e) => setF({ ...f, memoryClass: e.target.value })}>
              {CLASSES.map((c) => (
                <option key={c} value={c}>
                  {humanise(c)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Status" hint="Verified needs a source">
            <select value={f.status} onChange={(e) => setF({ ...f, status: e.target.value })}>
              <option value="hypothesis">Hypothesis</option>
              <option value="verified">Verified</option>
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
        </div>
        <div className="two">
          <Field label="Source">
            <input
              value={f.source}
              onChange={(e) => setF({ ...f, source: e.target.value })}
              placeholder="package.json, a URL, a test"
            />
          </Field>
          <Field label="Tags">
            <input
              value={f.tags}
              onChange={(e) => setF({ ...f, tags: e.target.value })}
              placeholder="comma separated"
            />
          </Field>
        </div>
        <div className="row">
          <button className="primary" disabled={save.busy}>
            Save
          </button>
          <button type="button" onClick={close}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
