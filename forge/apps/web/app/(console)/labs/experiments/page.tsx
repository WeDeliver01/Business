"use client";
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
import { humanise, num, short, when } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import type { Project } from "@/lib/types";

interface Metric {
  name: string;
  direction: string;
  unit: string;
}
interface Experiment {
  id: string;
  projectId: string;
  title: string;
  hypothesis: string;
  control: string;
  candidates: string[];
  metrics: Metric[];
  acceptance: { metric: string; minImprovementPct: number; maxRegressionPct: number }[];
  stoppingCriteria: string;
  status: string;
  createdAt: string;
}
interface Stats {
  n: number;
  mean: number | null;
  sd: number | null;
}
interface Analysis {
  candidates: {
    variant: string;
    accepted: boolean;
    enoughRuns: boolean;
    metrics: {
      metric: string;
      unit: string;
      control: Stats;
      candidate: Stats;
      improvementPct: number | null;
      meetsAcceptance: boolean | null;
    }[];
  }[];
  recommended: string | null;
}
interface ExperimentDetail extends Experiment {
  runs: {
    id: string;
    variant: string;
    metrics: Record<string, number>;
    commitSha: string;
    notes: string;
    createdAt: string;
  }[];
  analysis: Analysis;
}

export default function ExperimentsPage() {
  const me = useMe();
  const list = useApi<Experiment[]>("/experiments");
  const projects = useApi<Project[]>("/projects");
  const [selected, setSelected] = useState<string | null>(null);
  const current = selected ?? list.data?.[0]?.id ?? null;
  const name = (id: string) => projects.data?.find((p) => p.id === id)?.name ?? short(id);
  return (
    <>
      <PageHead
        title="Experiments"
        action={
          roleAtLeast(me.user.role, "engineer") ? (
            <Toggle label="New experiment" buttonClass="primary">
              {(close) => (
                <NewExperiment
                  projects={projects.data ?? []}
                  close={close}
                  onSaved={(id) => {
                    list.reload();
                    setSelected(id);
                  }}
                />
              )}
            </Toggle>
          ) : undefined
        }
      >
        A hypothesis, a control, candidates, metrics and acceptance thresholds, all fixed before the first
        run. A candidate is recommended only with at least three runs per side and every threshold met.
      </PageHead>
      <ErrorBanner error={list.error} />
      <div className="grid cols-3">
        <Card title="Experiments">
          <DataTable
            rows={list.data ?? []}
            rowKey={(x) => x.id}
            empty="No experiments yet."
            columns={[
              {
                key: "t",
                label: "Experiment",
                render: (x) => (
                  <button
                    className="small"
                    style={{
                      border: "none",
                      background: x.id === current ? "var(--accent-soft)" : "none",
                      padding: 2,
                      color: "var(--accent)",
                      textAlign: "left",
                    }}
                    onClick={() => setSelected(x.id)}
                  >
                    {x.title}
                  </button>
                ),
              },
              { key: "s", label: "Status", render: (x) => <Badge status={x.status} /> },
              { key: "p", label: "Project", render: (x) => name(x.projectId) },
            ]}
          />
        </Card>
        <div className="span-2">
          {current ? (
            <Detail key={current} id={current} onChanged={list.reload} />
          ) : (
            <Card>
              <Empty>Create an experiment to start.</Empty>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function fmt(n: number | null, unit: string) {
  return n === null ? "n/a" : `${num(n, 2)}${unit ? ` ${unit}` : ""}`;
}

function Detail({ id, onChanged }: { id: string; onChanged: () => void }) {
  const me = useMe();
  const d = useApi<ExperimentDetail>(`/experiments/${id}`);
  const conclude = useAction(async () => {
    await api.post(`/experiments/${id}/conclude`, {});
    d.reload();
    onChanged();
  });
  return (
    <Gate {...d} what="Loading experiment">
      {(x) => (
        <div className="stack">
          <Card title={x.title} hint={`Created ${when(x.createdAt)}`} action={<Badge status={x.status} />}>
            <KV
              items={[
                ["Hypothesis", x.hypothesis],
                [
                  "Control",
                  <span key="c" className="mono">
                    {x.control}
                  </span>,
                ],
                [
                  "Candidates",
                  <span key="v" className="mono">
                    {x.candidates.join(", ")}
                  </span>,
                ],
                [
                  "Metrics",
                  x.metrics
                    .map((m) => `${m.name} (${humanise(m.direction)}${m.unit ? `, ${m.unit}` : ""})`)
                    .join("; "),
                ],
                [
                  "Acceptance",
                  x.acceptance
                    .map((a) => `${a.metric}: at least ${a.minImprovementPct}% better`)
                    .join("; ") || "no regression",
                ],
                ["Stopping criteria", x.stoppingCriteria],
              ]}
            />
          </Card>
          <Card
            title="Analysis"
            hint="Means with run counts and standard deviation, so thin evidence is visible."
            action={
              x.analysis.recommended ? (
                <Badge tone="good" label={`Recommended: ${x.analysis.recommended}`} />
              ) : (
                <Badge tone="neutral" label="No recommendation yet" />
              )
            }
          >
            {x.analysis.candidates.map((c) => (
              <div key={c.variant} style={{ marginBottom: 12 }}>
                <div className="row" style={{ marginBottom: 6 }}>
                  <h3 className="mono">{c.variant}</h3>
                  {c.accepted ? (
                    <Badge status="accepted" />
                  ) : c.enoughRuns ? (
                    <Badge status="rejected" label="Does not meet thresholds" />
                  ) : (
                    <Badge status="pending" label="Needs at least 3 runs each" />
                  )}
                </div>
                <DataTable
                  rows={c.metrics}
                  rowKey={(m) => m.metric}
                  columns={[
                    { key: "m", label: "Metric", render: (m) => m.metric },
                    {
                      key: "c",
                      label: `Control (${x.control})`,
                      num: true,
                      render: (m) =>
                        `${fmt(m.control.mean, m.unit)} · n=${m.control.n}${m.control.sd != null ? ` · sd ${num(m.control.sd, 2)}` : ""}`,
                    },
                    {
                      key: "v",
                      label: "Candidate",
                      num: true,
                      render: (m) =>
                        `${fmt(m.candidate.mean, m.unit)} · n=${m.candidate.n}${m.candidate.sd != null ? ` · sd ${num(m.candidate.sd, 2)}` : ""}`,
                    },
                    {
                      key: "i",
                      label: "Improvement",
                      num: true,
                      render: (m) =>
                        m.improvementPct === null
                          ? "n/a"
                          : `${m.improvementPct >= 0 ? "+" : ""}${num(m.improvementPct, 1)}%`,
                    },
                    {
                      key: "a",
                      label: "Threshold",
                      render: (m) =>
                        m.meetsAcceptance === null ? (
                          ""
                        ) : m.meetsAcceptance ? (
                          <Badge status="passed" label="Met" />
                        ) : (
                          <Badge status="failed" label="Not met" />
                        ),
                    },
                  ]}
                />
              </div>
            ))}
            {x.status !== "concluded" && roleAtLeast(me.user.role, "reviewer") && (
              <div>
                <ErrorBanner error={conclude.error} />
                <button disabled={conclude.busy} onClick={() => void conclude.run()}>
                  Conclude and record the result in memory
                </button>
              </div>
            )}
          </Card>
          <Card
            title={`Runs (${x.runs.length})`}
            action={
              x.status !== "concluded" && roleAtLeast(me.user.role, "engineer") ? (
                <Toggle label="Record a run" buttonClass="small">
                  {(close) => <RecordRun exp={x} close={close} onSaved={d.reload} />}
                </Toggle>
              ) : undefined
            }
          >
            <DataTable
              rows={x.runs}
              rowKey={(r) => r.id}
              empty="No runs recorded."
              columns={[
                { key: "v", label: "Variant", render: (r) => <span className="mono">{r.variant}</span> },
                ...x.metrics.map((m) => ({
                  key: m.name,
                  label: m.name,
                  num: true,
                  render: (r: ExperimentDetail["runs"][number]) => fmt(r.metrics[m.name] ?? null, m.unit),
                })),
                {
                  key: "sha",
                  label: "Commit",
                  render: (r) => <span className="mono">{r.commitSha.slice(0, 10)}</span>,
                },
                { key: "n", label: "Notes", render: (r) => <span className="small muted">{r.notes}</span> },
                { key: "w", label: "When", render: (r) => when(r.createdAt) },
              ]}
            />
          </Card>
        </div>
      )}
    </Gate>
  );
}

function RecordRun({ exp, close, onSaved }: { exp: Experiment; close: () => void; onSaved: () => void }) {
  const [variant, setVariant] = useState(exp.control);
  const [values, setValues] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState("");
  const save = useAction(async () => {
    await api.post(`/experiments/${exp.id}/runs`, {
      variant,
      metrics: Object.fromEntries(
        Object.entries(values)
          .filter(([, v]) => v !== "")
          .map(([k, v]) => [k, Number(v)]),
      ),
      notes,
    });
    onSaved();
    close();
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    void save.run();
  }
  return (
    <form className="form" onSubmit={submit} style={{ width: 380 }}>
      <ErrorBanner error={save.error} />
      <select value={variant} onChange={(e) => setVariant(e.target.value)}>
        {[exp.control, ...exp.candidates].map((v) => (
          <option key={v}>{v}</option>
        ))}
      </select>
      {exp.metrics.map((m) => (
        <input
          key={m.name}
          type="number"
          step="any"
          placeholder={`${m.name}${m.unit ? ` (${m.unit})` : ""}`}
          value={values[m.name] ?? ""}
          onChange={(e) => setValues({ ...values, [m.name]: e.target.value })}
          required
        />
      ))}
      <input placeholder="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} />
      <div className="row">
        <button className="primary small" disabled={save.busy}>
          Record
        </button>
        <button type="button" className="small" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function NewExperiment({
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
    title: "",
    hypothesis: "",
    control: "control",
    candidates: "candidate",
    metric: "p50_ms",
    direction: "lower_is_better",
    unit: "ms",
    minImprovementPct: 10,
  });
  const save = useAction(async () => {
    const x = await api.post<Experiment>("/experiments", {
      projectId: f.projectId,
      title: f.title,
      hypothesis: f.hypothesis,
      control: f.control,
      candidates: f.candidates
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
      metrics: [{ name: f.metric, direction: f.direction, unit: f.unit }],
      acceptance: [{ metric: f.metric, minImprovementPct: Number(f.minImprovementPct) }],
    });
    onSaved(x.id);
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
        width: 560,
        boxShadow: "0 6px 24px rgba(0,0,0,0.12)",
      }}
    >
      <form className="form" onSubmit={submit}>
        <h2>New experiment</h2>
        <ErrorBanner error={save.error} />
        <div className="two">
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
        </div>
        <Field label="Hypothesis">
          <textarea
            value={f.hypothesis}
            onChange={(e) => setF({ ...f, hypothesis: e.target.value })}
            required
            minLength={10}
          />
        </Field>
        <div className="two">
          <Field label="Control">
            <input value={f.control} onChange={(e) => setF({ ...f, control: e.target.value })} required />
          </Field>
          <Field label="Candidates" hint="Comma separated">
            <input
              value={f.candidates}
              onChange={(e) => setF({ ...f, candidates: e.target.value })}
              required
            />
          </Field>
        </div>
        <div className="three">
          <Field label="Primary metric">
            <input value={f.metric} onChange={(e) => setF({ ...f, metric: e.target.value })} required />
          </Field>
          <Field label="Direction">
            <select value={f.direction} onChange={(e) => setF({ ...f, direction: e.target.value })}>
              <option value="lower_is_better">Lower is better</option>
              <option value="higher_is_better">Higher is better</option>
            </select>
          </Field>
          <Field label="Unit">
            <input value={f.unit} onChange={(e) => setF({ ...f, unit: e.target.value })} />
          </Field>
        </div>
        <Field label="Minimum improvement to accept (%)">
          <input
            type="number"
            value={f.minImprovementPct}
            onChange={(e) => setF({ ...f, minImprovementPct: Number(e.target.value) })}
          />
        </Field>
        <div className="row">
          <button className="primary" disabled={save.busy}>
            Create
          </button>
          <button type="button" onClick={close}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}
