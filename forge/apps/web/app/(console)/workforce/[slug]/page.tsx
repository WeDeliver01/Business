"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { roleAtLeast, useMe } from "@/components/shell";
import { Badge, Card, DataTable, ErrorBanner, Field, Gate, KV, PageHead } from "@/components/ui";
import { api } from "@/lib/api";
import { humanise, num, pct, short, usd, when } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import type { Agent, AgentRun } from "@/lib/types";

interface AgentDetail {
  agent: Agent;
  versions: { version: number; promptHash: string; createdBy: string; createdAt: string }[];
  recentRuns: AgentRun[];
}

const TOOLS = [
  "repo.list_files",
  "repo.read_file",
  "repo.search",
  "repo.diff",
  "repo.write_file",
  "repo.apply_patch",
  "dev.run",
  "dev.run_tests",
  "memory.search",
  "memory.propose",
  "research.fetch_url",
];

export default function AgentPage() {
  const { slug } = useParams<{ slug: string }>();
  const detail = useApi<AgentDetail>(`/agents/${slug}`);
  const me = useMe();
  const [editing, setEditing] = useState(false);
  return (
    <Gate {...detail} what="Loading agent">
      {(d) => (
        <>
          <PageHead
            title={d.agent.name}
            action={
              roleAtLeast(me.user.role, "admin") && !editing ? (
                <div className="row">
                  <button onClick={() => setEditing(true)}>Edit (new version)</button>
                  <StatusButton agent={d.agent} onDone={detail.reload} />
                </div>
              ) : undefined
            }
          >
            {humanise(d.agent.department)} · version {d.agent.version} · <Badge status={d.agent.status} />
          </PageHead>
          {editing ? (
            <Editor
              agent={d.agent}
              onDone={() => {
                setEditing(false);
                detail.reload();
              }}
            />
          ) : (
            <View d={d} />
          )}
        </>
      )}
    </Gate>
  );
}

function StatusButton({ agent, onDone }: { agent: Agent; onDone: () => void }) {
  const next = agent.status === "active" ? "retired" : "active";
  const act = useAction(async () => {
    await api.post(`/agents/${agent.slug}/status`, { status: next });
    onDone();
  });
  return (
    <button
      className={next === "retired" ? "danger" : ""}
      disabled={act.busy}
      onClick={() => void act.run()}
      title={act.error ?? ""}
    >
      {next === "retired" ? "Retire" : "Reactivate"}
    </button>
  );
}

function View({ d }: { d: AgentDetail }) {
  const a = d.agent;
  return (
    <div className="grid cols-3">
      <div className="stack span-2">
        <Card title="Mission and instructions">
          <p style={{ marginTop: 0 }}>{a.description}</p>
          <pre>{a.systemInstructions}</pre>
        </Card>
        <Card title="Recent runs">
          <DataTable
            rows={d.recentRuns}
            rowKey={(r) => r.id}
            empty="This agent has not run yet."
            columns={[
              {
                key: "t",
                label: "Task",
                render: (r) => <Link href={`/tasks/${r.taskId}`}>{short(r.taskId)}</Link>,
              },
              { key: "v", label: "Version", num: true, render: (r) => `v${r.agentVersion}` },
              { key: "o", label: "Outcome", render: (r) => <Badge status={r.outcome ?? r.status} /> },
              { key: "s", label: "Steps", num: true, render: (r) => r.steps },
              { key: "tok", label: "Tokens", num: true, render: (r) => num(r.inputTokens + r.outputTokens) },
              { key: "c", label: "Cost", num: true, render: (r) => usd(r.costUsd) },
              {
                key: "conf",
                label: "Confidence",
                num: true,
                render: (r) => (r.confidence != null ? pct(r.confidence) : ""),
              },
              { key: "w", label: "Started", render: (r) => when(r.startedAt) },
            ]}
          />
        </Card>
      </div>
      <div className="stack">
        <Card title="Authority">
          <KV
            items={[
              ["Permission level", humanise(a.permissionLevel)],
              [
                "Allowed tools",
                <span key="a" className="mono small">
                  {a.allowedTools.join(", ") || "none"}
                </span>,
              ],
              [
                "Denied tools",
                <span key="d" className="mono small">
                  {a.deniedTools.join(", ") || "none"}
                </span>,
              ],
              ["Max data classification", a.maxDataClassification],
              ["Capabilities", a.capabilities.join(", ")],
            ]}
          />
        </Card>
        <Card title="Model and limits">
          <KV
            items={[
              ["Workload class", humanise(a.modelPolicy.workloadClass)],
              ["Escalation", a.modelPolicy.allowEscalation ? "allowed after repeated invalid output" : "off"],
              ["Max steps", String(a.maxSteps)],
              ["Max output tokens", num(a.maxOutputTokens)],
              ["Max cost per run", usd(a.maxCostUsd, 2)],
              ["Timeout", `${a.timeoutSeconds}s`],
              ["Concurrency", String(a.concurrencyLimit)],
              ["Exact cache", a.cachePolicy.exact ? `on, ${a.cachePolicy.ttlSeconds}s` : "off"],
              [
                "Semantic cache",
                a.cachePolicy.semantic ? `on, threshold ${a.cachePolicy.semanticThreshold}` : "off",
              ],
              ["Memory", `${a.memoryPolicy.classes.join(", ")} (max ${a.memoryPolicy.maxRecords})`],
            ]}
          />
        </Card>
        <Card title="Versions">
          <ul className="list-plain">
            {d.versions.map((v) => (
              <li key={v.version}>
                v{v.version}{" "}
                <span className="faint">
                  {when(v.createdAt)} by {v.createdBy}
                </span>{" "}
                <span className="mono faint">{v.promptHash.slice(0, 10)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </div>
  );
}

function Editor({ agent, onDone }: { agent: Agent; onDone: () => void }) {
  const [f, setF] = useState({
    description: agent.description,
    systemInstructions: agent.systemInstructions,
    permissionLevel: agent.permissionLevel,
    allowedTools: agent.allowedTools,
    workloadClass: agent.modelPolicy.workloadClass,
    maxSteps: agent.maxSteps,
    maxCostUsd: agent.maxCostUsd,
    concurrencyLimit: agent.concurrencyLimit,
  });
  const save = useAction(async () => {
    const {
      id: _i,
      tenantId: _t,
      version: _v,
      status: _s,
      createdAt: _c,
      stats: _st,
      state: _sa,
      ...base
    } = agent as Agent & { tenantId?: string };
    await api.put(`/agents/${agent.slug}`, {
      ...base,
      description: f.description,
      systemInstructions: f.systemInstructions,
      permissionLevel: f.permissionLevel,
      allowedTools: f.allowedTools,
      modelPolicy: { ...agent.modelPolicy, workloadClass: f.workloadClass },
      maxSteps: Number(f.maxSteps),
      maxCostUsd: Number(f.maxCostUsd),
      concurrencyLimit: Number(f.concurrencyLimit),
    });
    onDone();
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    void save.run();
  }
  return (
    <Card
      title={`Edit ${agent.name}`}
      hint={`Saving creates version v${agent.version + 1}; runs in flight keep the version they started with.`}
    >
      <form className="form" onSubmit={submit}>
        <ErrorBanner error={save.error} />
        <Field label="Description">
          <input value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} />
        </Field>
        <Field label="Instructions">
          <textarea
            style={{ minHeight: 220 }}
            value={f.systemInstructions}
            onChange={(e) => setF({ ...f, systemInstructions: e.target.value })}
          />
        </Field>
        <div className="three">
          <Field label="Permission level" hint="Widening is checked by policy">
            <select
              value={f.permissionLevel}
              onChange={(e) => setF({ ...f, permissionLevel: e.target.value })}
            >
              {["observe", "experiment", "propose", "execute"].map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          </Field>
          <Field label="Workload class">
            <select value={f.workloadClass} onChange={(e) => setF({ ...f, workloadClass: e.target.value })}>
              {["deterministic", "routine", "standard_coding", "complex_reasoning", "security_sensitive"].map(
                (l) => (
                  <option key={l}>{l}</option>
                ),
              )}
            </select>
          </Field>
          <Field label="Max steps">
            <input
              type="number"
              min={1}
              max={100}
              value={f.maxSteps}
              onChange={(e) => setF({ ...f, maxSteps: Number(e.target.value) })}
            />
          </Field>
        </div>
        <div className="two">
          <Field label="Max cost per run (USD)">
            <input
              type="number"
              min={0.01}
              step={0.5}
              value={f.maxCostUsd}
              onChange={(e) => setF({ ...f, maxCostUsd: Number(e.target.value) })}
            />
          </Field>
          <Field label="Concurrency">
            <input
              type="number"
              min={1}
              max={100}
              value={f.concurrencyLimit}
              onChange={(e) => setF({ ...f, concurrencyLimit: Number(e.target.value) })}
            />
          </Field>
        </div>
        <fieldset style={{ border: "1px solid var(--border)", borderRadius: 6 }}>
          <legend className="small muted">Allowed tools</legend>
          <div className="row">
            {TOOLS.map((t) => (
              <label key={t} className="row small mono" style={{ marginRight: 12 }}>
                <input
                  type="checkbox"
                  checked={f.allowedTools.includes(t)}
                  onChange={(e) =>
                    setF({
                      ...f,
                      allowedTools: e.target.checked
                        ? [...f.allowedTools, t]
                        : f.allowedTools.filter((x) => x !== t),
                    })
                  }
                />
                {t}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="row">
          <button className="primary" disabled={save.busy}>
            Save new version
          </button>
          <button type="button" onClick={onDone}>
            Cancel
          </button>
        </div>
      </form>
    </Card>
  );
}
