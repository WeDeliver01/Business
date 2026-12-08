"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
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
  Meter,
  PageHead,
  Tabs,
} from "@/components/ui";
import { api } from "@/lib/api";
import { humanise, short, usd, when } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import type { Page, Project, Task } from "@/lib/types";

interface GraphNode {
  id: string;
  nodeType: string;
  key: string;
  label: string;
}
interface Graph {
  nodes: GraphNode[];
  edges: { from: string; to: string; type: string }[];
}
interface Decision {
  id: string;
  title: string;
  context: string;
  decision: string;
  consequences: string;
  status: string;
  createdAt: string;
}

type TabKey = "overview" | "graph" | "decisions" | "settings";

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  const project = useApi<Project>(`/projects/${id}`, {
    live: (e) => e.projectId === id && /^(project|workflow)\./.test(e.eventType),
  });
  const [tab, setTab] = useState<TabKey>("overview");
  return (
    <Gate {...project} what="Loading project">
      {(p) => (
        <>
          <PageHead
            title={p.name}
            action={
              <Link className="button primary" href={`/tasks/new?projectId=${p.id}`}>
                New task
              </Link>
            }
          >
            <span className="mono">
              {p.repositoryFullName ?? p.repositoryUrl ?? "No repository connected"}
            </span>{" "}
            · branch {p.defaultBranch}
          </PageHead>
          <Tabs
            value={tab}
            onChange={setTab}
            tabs={[
              { key: "overview", label: "Overview" },
              { key: "graph", label: "Knowledge graph" },
              { key: "decisions", label: "Decisions" },
              { key: "settings", label: "Settings" },
            ]}
          />
          {tab === "overview" && <Overview p={p} />}
          {tab === "graph" && <GraphView projectId={p.id} />}
          {tab === "decisions" && <Decisions projectId={p.id} />}
          {tab === "settings" && <Settings p={p} onSaved={project.reload} />}
        </>
      )}
    </Gate>
  );
}

function Overview({ p }: { p: Project }) {
  const tasks = useApi<Page<Task>>(`/tasks?projectId=${p.id}&limit=15`, {
    live: (e) => e.projectId === p.id && e.eventType.startsWith("task."),
  });
  const prof = p.profile;
  const langs = Object.entries(prof.languages ?? {}).sort((a, b) => b[1] - a[1]);
  return (
    <div className="grid cols-3">
      <div className="stack span-2">
        {p.description && (
          <Card>
            <p style={{ margin: 0 }}>{p.description}</p>
          </Card>
        )}
        <Card title="Recent tasks" action={<Link href={`/tasks?projectId=${p.id}`}>All</Link>}>
          <DataTable
            rows={tasks.data?.items ?? []}
            rowKey={(t) => t.id}
            empty="No tasks yet."
            columns={[
              { key: "t", label: "Task", render: (t) => <Link href={`/tasks/${t.id}`}>{t.title}</Link> },
              { key: "s", label: "Status", render: (t) => <Badge status={t.status} /> },
              { key: "r", label: "Risk", render: (t) => <Badge status={t.riskLevel} /> },
              { key: "c", label: "Spent", num: true, render: (t) => usd(t.spentUsd) },
              { key: "w", label: "Created", render: (t) => when(t.createdAt) },
            ]}
          />
        </Card>
        <Card
          title="Repository profile"
          hint="Built deterministically when FORGE first opens the repository. No model was used."
        >
          {Object.keys(prof).length === 0 ? (
            <Empty>Not profiled yet. The first task on this project profiles the repository.</Empty>
          ) : (
            <KV
              items={[
                ["Languages", langs.map(([l, n]) => `${l} (${n} files)`).join(", ")],
                ["Frameworks", (prof.frameworks ?? []).join(", ") || "none detected"],
                ["Package managers", (prof.packageManagers ?? []).join(", ")],
                [
                  "Commands",
                  Object.entries(prof.commands ?? {})
                    .map(([k, v]) => `${k}: ${v}`)
                    .join(" · ") || "none detected",
                ],
                ["Modules", (prof.modules ?? []).join(", ")],
                ["Test files", `${prof.testFiles?.length ?? 0}`],
                ["Dependencies", (prof.dependencies ?? []).map((d) => d.name).join(", ")],
                ["CI", (prof.ciFiles ?? []).join(", ") || "none"],
                ["Files", String(prof.fileCount ?? "")],
              ]}
            />
          )}
        </Card>
      </div>
      <div className="stack">
        <Card title="Budget" hint="This month">
          <div className="stat">
            <div className="value">{usd(p.monthSpendUsd)}</div>
            <Meter value={Number(p.monthSpendUsd)} max={Number(p.monthlyBudgetUsd)} />
            <div className="sub">of {usd(p.monthlyBudgetUsd, 0)}</div>
          </div>
        </Card>
        <Card title="Guard rails">
          <KV
            items={[
              ["Risk tier", <Badge key="r" status={p.riskTier} />],
              ["Data classification", p.dataClassification],
              [
                "Sensitive paths",
                p.sensitivePaths.length ? (
                  <span className="mono small">{p.sensitivePaths.join(", ")}</span>
                ) : (
                  "none"
                ),
              ],
              ["Test command", p.testCommand ? <span className="mono">{p.testCommand}</span> : "not set"],
            ]}
          />
        </Card>
        <Card title="Members">
          <ul className="list-plain">
            {(p.members ?? []).map((m) => (
              <li key={m.userId}>
                {m.name} <span className="faint">{m.role}</span>
              </li>
            ))}
          </ul>
          <p className="faint" style={{ marginBottom: 0 }}>
            Owners and admins see every project.
          </p>
        </Card>
      </div>
    </div>
  );
}

const TYPE_ORDER = [
  "Project",
  "Repository",
  "Service",
  "File",
  "Test",
  "Package",
  "Migration",
  "PullRequest",
  "Task",
  "Decision",
  "Defect",
];

function GraphView({ projectId }: { projectId: string }) {
  const graph = useApi<Graph>(`/projects/${projectId}/knowledge-graph`);
  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const impact = useApi<(GraphNode & { distance: number; via: string })[]>(
    selected ? `/projects/${projectId}/knowledge-graph/${selected}/impact` : null,
  );
  return (
    <Gate {...graph} what="Loading graph">
      {(g) => {
        if (!g.nodes.length)
          return (
            <Card>
              <Empty>The graph fills in as FORGE profiles the repository and delivers changes.</Empty>
            </Card>
          );
        const byId = new Map(g.nodes.map((n) => [n.id, n]));
        const groups = TYPE_ORDER.map(
          (t) =>
            [
              t,
              g.nodes.filter((n) => n.nodeType === t && n.label.toLowerCase().includes(filter.toLowerCase())),
            ] as const,
        ).filter(([, ns]) => ns.length);
        const sel = selected ? byId.get(selected) : null;
        const out = sel ? g.edges.filter((e) => e.from === sel.id) : [];
        const inc = sel ? g.edges.filter((e) => e.to === sel.id) : [];
        return (
          <div className="grid cols-3">
            <Card
              title={`${g.nodes.length} nodes, ${g.edges.length} edges`}
              action={
                <input
                  placeholder="Filter"
                  value={filter}
                  onChange={(e) => setFilter(e.target.value)}
                  style={{ width: 140 }}
                />
              }
            >
              <div className="stack" style={{ gap: 10, maxHeight: 620, overflowY: "auto" }}>
                {groups.map(([type, nodes]) => (
                  <div key={type}>
                    <h3 style={{ marginBottom: 4 }}>
                      {humanise(type)} <span className="faint">{nodes.length}</span>
                    </h3>
                    {nodes.map((n) => (
                      <div key={n.id}>
                        <button
                          className="small"
                          style={{
                            border: "none",
                            background: n.id === selected ? "var(--accent-soft)" : "none",
                            padding: "1px 4px",
                            color: "var(--accent)",
                            textAlign: "left",
                          }}
                          onClick={() => setSelected(n.id)}
                        >
                          <span className="mono">{n.label}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </Card>
            <div className="span-2 stack">
              {sel ? (
                <>
                  <Card title={sel.label} hint={humanise(sel.nodeType)}>
                    <div className="grid cols-2">
                      <div>
                        <h3 style={{ marginBottom: 4 }}>Outgoing</h3>
                        {out.length ? (
                          <ul className="list-plain">
                            {out.map((e, i) => (
                              <li key={i}>
                                <span className="faint">{humanise(e.type)}</span>{" "}
                                <span className="mono small">{byId.get(e.to)?.label ?? short(e.to)}</span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <span className="faint">none</span>
                        )}
                      </div>
                      <div>
                        <h3 style={{ marginBottom: 4 }}>Incoming</h3>
                        {inc.length ? (
                          <ul className="list-plain">
                            {inc.map((e, i) => (
                              <li key={i}>
                                <span className="mono small">{byId.get(e.from)?.label ?? short(e.from)}</span>{" "}
                                <span className="faint">{humanise(e.type)}</span>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <span className="faint">none</span>
                        )}
                      </div>
                    </div>
                  </Card>
                  <Card
                    title="Impact"
                    hint="What a change here could affect: dependents, callers, readers and the tests that cover them, up to three hops."
                  >
                    <DataTable
                      rows={impact.data ?? []}
                      rowKey={(n) => n.id}
                      empty={impact.loading ? "Working it out..." : "Nothing recorded depends on this."}
                      columns={[
                        { key: "d", label: "Hops", num: true, render: (n) => n.distance },
                        { key: "t", label: "Type", render: (n) => humanise(n.nodeType) },
                        { key: "l", label: "Node", render: (n) => <span className="mono">{n.label}</span> },
                        { key: "v", label: "Via", render: (n) => humanise(n.via) },
                      ]}
                    />
                  </Card>
                </>
              ) : (
                <Card>
                  <Empty>Select a node to see its relations and impact.</Empty>
                </Card>
              )}
            </div>
          </div>
        );
      }}
    </Gate>
  );
}

function Decisions({ projectId }: { projectId: string }) {
  const me = useMe();
  const list = useApi<Decision[]>(`/projects/${projectId}/decisions`);
  const [f, setF] = useState({ title: "", context: "", decision: "", consequences: "" });
  const save = useAction(async () => {
    await api.post(`/projects/${projectId}/decisions`, f);
    setF({ title: "", context: "", decision: "", consequences: "" });
    list.reload();
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    void save.run();
  }
  return (
    <div className="grid cols-3">
      <div className="span-2 stack">
        {(list.data ?? []).length === 0 && (
          <Card>
            <Empty>No architecture decisions recorded.</Empty>
          </Card>
        )}
        {(list.data ?? []).map((d) => (
          <Card
            key={d.id}
            title={d.title}
            hint={when(d.createdAt)}
            action={<Badge status={d.status === "accepted" ? "accepted" : d.status} />}
          >
            <KV
              items={[
                ["Context", d.context],
                ["Decision", d.decision],
                ["Consequences", d.consequences || "none recorded"],
              ]}
            />
          </Card>
        ))}
      </div>
      {roleAtLeast(me.user.role, "engineer") && (
        <Card title="Record a decision">
          <form className="form" onSubmit={submit}>
            <ErrorBanner error={save.error} />
            <Field label="Title">
              <input
                value={f.title}
                onChange={(e) => setF({ ...f, title: e.target.value })}
                required
                minLength={3}
              />
            </Field>
            <Field label="Context">
              <textarea
                value={f.context}
                onChange={(e) => setF({ ...f, context: e.target.value })}
                required
              />
            </Field>
            <Field label="Decision">
              <textarea
                value={f.decision}
                onChange={(e) => setF({ ...f, decision: e.target.value })}
                required
              />
            </Field>
            <Field label="Consequences">
              <textarea
                value={f.consequences}
                onChange={(e) => setF({ ...f, consequences: e.target.value })}
              />
            </Field>
            <button className="primary" disabled={save.busy}>
              Record
            </button>
          </form>
        </Card>
      )}
    </div>
  );
}

function Settings({ p, onSaved }: { p: Project; onSaved: () => void }) {
  const me = useMe();
  const canEdit = roleAtLeast(me.user.role, "engineer");
  const [f, setF] = useState({
    name: p.name,
    description: p.description,
    riskTier: p.riskTier,
    monthlyBudgetUsd: p.monthlyBudgetUsd,
    dataClassification: p.dataClassification,
    testCommand: p.testCommand ?? "",
    lintCommand: p.lintCommand ?? "",
    buildCommand: p.buildCommand ?? "",
    sensitivePaths: p.sensitivePaths.join(", "),
  });
  const [saved, setSaved] = useState(false);
  const save = useAction(async () => {
    await api.patch(`/projects/${p.id}`, {
      version: p.version,
      name: f.name,
      description: f.description,
      riskTier: f.riskTier,
      monthlyBudgetUsd: Number(f.monthlyBudgetUsd),
      dataClassification: f.dataClassification,
      testCommand: f.testCommand || undefined,
      lintCommand: f.lintCommand || undefined,
      buildCommand: f.buildCommand || undefined,
      sensitivePaths: f.sensitivePaths
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    });
    setSaved(true);
    onSaved();
  });
  const invalidate = useAction(async () => {
    const r = await api.post<{ exact: number; semantic: number }>("/intelligence/cache/invalidate", {
      projectId: p.id,
      reason: "Manual invalidation from the console",
    });
    window.alert(`Cleared ${r.exact} exact and ${r.semantic} semantic cache entries.`);
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    setSaved(false);
    void save.run();
  }
  return (
    <div className="grid cols-3">
      <Card
        title="Project settings"
        className="span-2"
        hint="Saved with optimistic locking: if someone else saved first you will be asked to reload."
      >
        <form className="form" onSubmit={submit}>
          <ErrorBanner error={save.error} />
          {saved && <div className="banner info">Saved.</div>}
          <div className="two">
            <Field label="Name">
              <input
                value={f.name}
                disabled={!canEdit}
                onChange={(e) => setF({ ...f, name: e.target.value })}
              />
            </Field>
            <Field label="Monthly budget (USD)">
              <input
                type="number"
                min={0}
                value={f.monthlyBudgetUsd}
                disabled={!canEdit}
                onChange={(e) => setF({ ...f, monthlyBudgetUsd: Number(e.target.value) })}
              />
            </Field>
          </div>
          <Field label="Description">
            <textarea
              value={f.description}
              disabled={!canEdit}
              onChange={(e) => setF({ ...f, description: e.target.value })}
            />
          </Field>
          <div className="two">
            <Field label="Risk tier">
              <select
                value={f.riskTier}
                disabled={!canEdit}
                onChange={(e) => setF({ ...f, riskTier: e.target.value })}
              >
                {["low", "moderate", "high", "critical"].map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </Field>
            <Field label="Data classification">
              <select
                value={f.dataClassification}
                disabled={!canEdit}
                onChange={(e) => setF({ ...f, dataClassification: e.target.value })}
              >
                {["public", "internal", "confidential", "restricted"].map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </Field>
          </div>
          <div className="three">
            <Field label="Test command">
              <input
                value={f.testCommand}
                disabled={!canEdit}
                onChange={(e) => setF({ ...f, testCommand: e.target.value })}
              />
            </Field>
            <Field label="Lint command">
              <input
                value={f.lintCommand}
                disabled={!canEdit}
                onChange={(e) => setF({ ...f, lintCommand: e.target.value })}
              />
            </Field>
            <Field label="Build command">
              <input
                value={f.buildCommand}
                disabled={!canEdit}
                onChange={(e) => setF({ ...f, buildCommand: e.target.value })}
              />
            </Field>
          </div>
          <Field label="Sensitive paths" hint="Comma separated globs. Agent writes here need approval.">
            <input
              value={f.sensitivePaths}
              disabled={!canEdit}
              onChange={(e) => setF({ ...f, sensitivePaths: e.target.value })}
            />
          </Field>
          {canEdit && (
            <div>
              <button className="primary" disabled={save.busy}>
                Save
              </button>
            </div>
          )}
        </form>
      </Card>
      {canEdit && (
        <Card
          title="Caches"
          hint="Model and tool caches are keyed to the repository commit. Clear them if results look stale."
        >
          <ErrorBanner error={invalidate.error} />
          <button disabled={invalidate.busy} onClick={() => void invalidate.run()}>
            Clear this project&apos;s caches
          </button>
        </Card>
      )}
    </div>
  );
}
