"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { roleAtLeast, useMe } from "@/components/shell";
import {
  Badge,
  Card,
  DataTable,
  Diff,
  Empty,
  ErrorBanner,
  Gate,
  KV,
  Meter,
  PageHead,
  Tabs,
} from "@/components/ui";
import { api } from "@/lib/api";
import { describeEvent, eventTone } from "@/lib/events";
import { duration, humanise, num, pct, short, stamp, usd, when } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import type { AgentRun, Artefact, Project, TaskDetail } from "@/lib/types";

type TabKey = "overview" | "timeline" | "agents" | "tools" | "tests" | "review" | "artefacts";

export default function TaskPage() {
  const { id } = useParams<{ id: string }>();
  const detail = useApi<TaskDetail>(`/tasks/${id}`, {
    live: (e) => Boolean(e.workflowId) || e.taskId === id,
  });
  const [tab, setTab] = useState<TabKey>("overview");
  return (
    <Gate {...detail} what="Loading task">
      {(d) => (
        <>
          <Header d={d} reload={detail.reload} />
          <ErrorBanner error={detail.error} />
          <Tabs
            value={tab}
            onChange={setTab}
            tabs={[
              { key: "overview", label: "Overview" },
              { key: "timeline", label: `Timeline (${d.timeline.length})` },
              { key: "agents", label: `Agent runs (${d.agentRuns.length})` },
              { key: "tools", label: `Tool calls (${d.toolInvocations.length})` },
              { key: "tests", label: `Tests (${d.testRuns.length})` },
              {
                key: "review",
                label: `Review and approvals (${d.reviewFindings.length + d.approvals.length})`,
              },
              { key: "artefacts", label: `Artefacts (${d.artefacts.length})` },
            ]}
          />
          {tab === "overview" && <Overview d={d} />}
          {tab === "timeline" && <Timeline d={d} />}
          {tab === "agents" && <Runs runs={d.agentRuns} titles={titles(d)} />}
          {tab === "tools" && <Tools d={d} />}
          {tab === "tests" && <Tests d={d} />}
          {tab === "review" && <Review d={d} />}
          {tab === "artefacts" && <Artefacts d={d} />}
        </>
      )}
    </Gate>
  );
}

function titles(d: TaskDetail): Record<string, string> {
  return Object.fromEntries([d.task, ...d.subtasks].map((t) => [t.id, t.title]));
}

function Header({ d, reload }: { d: TaskDetail; reload: () => void }) {
  const me = useMe();
  const project = useApi<Project>(`/projects/${d.task.projectId}`);
  const wf = d.workflow;
  const open = wf && !["completed", "failed", "cancelled", "rejected"].includes(wf.status);
  const control = useAction(async (action: "pause" | "resume" | "cancel") => {
    const reason =
      action === "cancel" ? (window.prompt("Why cancel this workflow?") ?? undefined) : undefined;
    if (action === "cancel" && reason === undefined) return;
    await api.post(`/workflows/${wf!.id}/${action}`, { reason });
    reload();
  });
  const spent =
    Number(wf?.spentUsd ?? d.task.spentUsd ?? 0) ||
    d.agentRuns.reduce((s, r) => s + Number(r.costUsd ?? 0), 0);
  const budget = Number(wf?.budgetUsd ?? d.task.budget.maxUsd);
  return (
    <>
      <PageHead
        title={d.task.title}
        action={
          open && roleAtLeast(me.user.role, "engineer") ? (
            <div className="row">
              {d.live?.paused || wf?.status === "paused" ? (
                <button disabled={control.busy} onClick={() => void control.run("resume")}>
                  Resume
                </button>
              ) : (
                <button disabled={control.busy} onClick={() => void control.run("pause")}>
                  Pause
                </button>
              )}
              <button className="danger" disabled={control.busy} onClick={() => void control.run("cancel")}>
                Cancel
              </button>
            </div>
          ) : undefined
        }
      >
        {d.task.parentTaskId && (
          <>
            Subtask of <Link href={`/tasks/${d.task.parentTaskId}`}>{short(d.task.parentTaskId)}</Link> ·{" "}
          </>
        )}
        <Link href={`/projects/${d.task.projectId}`}>{project.data?.name ?? "Project"}</Link> ·{" "}
        {humanise(d.task.kind)} · created {when(d.task.createdAt)}
      </PageHead>
      <ErrorBanner error={control.error} />
      <div className="grid cols-4" style={{ marginBottom: 14 }}>
        <div className="card stat">
          <div className="label">Status</div>
          <div className="value" style={{ fontSize: 16, marginTop: 6 }}>
            <Badge status={d.task.status} />
          </div>
          <div className="sub">{d.task.statusReason}</div>
        </div>
        <div className="card stat">
          <div className="label">Workflow phase</div>
          <div className="value" style={{ fontSize: 16, marginTop: 6 }}>
            {d.live ? <Badge status={d.live.phase} /> : wf ? <Badge status={wf.status} /> : "none"}
            {d.live?.paused && <Badge status="paused" />}
          </div>
          <div className="sub">{wf ? `${humanise(wf.kind)} · ${wf.temporalWorkflowId}` : ""}</div>
        </div>
        <div className="card stat">
          <div className="label">Risk</div>
          <div className="value" style={{ fontSize: 16, marginTop: 6 }}>
            <Badge status={d.task.riskLevel} />
          </div>
          <div className="sub">Priority {d.task.priority}</div>
        </div>
        <div className="card stat">
          <div className="label">Spend</div>
          <div className="value">{usd(spent)}</div>
          <Meter value={spent} max={budget} />
          <div className="sub">Budget {usd(budget, 2)}</div>
        </div>
      </div>
    </>
  );
}

function Overview({ d }: { d: TaskDetail }) {
  const pr = d.pullRequests[0];
  const deps = (id: string) =>
    d.dependencies
      .filter((x) => x.taskId === id)
      .map((x) => d.subtasks.find((s) => s.id === x.dependsOnTaskId)?.title ?? short(x.dependsOnTaskId));
  const pending = d.approvals.filter((a) => a.status === "pending");
  const result = d.task.result ?? d.agentRuns.filter((r) => r.taskId === d.task.id).at(-1)?.result;
  return (
    <div className="grid cols-3">
      <div className="stack span-2">
        {pending.length > 0 && (
          <div className="banner">
            Waiting for a decision:{" "}
            {pending.map((a) => (
              <Link key={a.id} href={`/approvals?id=${a.id}`} style={{ marginRight: 10 }}>
                {a.summary}
              </Link>
            ))}
          </div>
        )}
        <Card title="Objective">
          <p style={{ marginTop: 0, whiteSpace: "pre-wrap" }}>{d.task.objective}</p>
          <h3 style={{ margin: "10px 0 6px" }}>Acceptance criteria</h3>
          <ul className="list-plain">
            {d.task.acceptanceCriteria.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </Card>
        <Card
          title="Plan"
          hint="Subtasks created by the Project Director. Writers run one at a time on the shared branch; read-only work runs alongside."
        >
          <DataTable
            rows={d.subtasks}
            rowKey={(t) => t.id}
            empty="Not planned yet."
            columns={[
              { key: "t", label: "Subtask", render: (t) => <Link href={`/tasks/${t.id}`}>{t.title}</Link> },
              { key: "r", label: "Agent", render: (t) => humanise(t.role) },
              { key: "s", label: "Status", render: (t) => <Badge status={t.status} /> },
              {
                key: "d",
                label: "After",
                render: (t) => <span className="small muted">{deps(t.id).join(", ")}</span>,
              },
              { key: "a", label: "Attempt", num: true, render: (t) => t.attempt + 1 },
              { key: "c", label: "Spent", num: true, render: (t) => usd(t.spentUsd) },
            ]}
          />
        </Card>
        {result && (
          <Card title="Result" action={<Badge status={result.outcome} />}>
            <p style={{ marginTop: 0 }}>{result.summary}</p>
            {(result.findings ?? []).length > 0 && (
              <ul className="list-plain">
                {result.findings!.map((f, i) => (
                  <li key={i}>
                    {f.summary} <span className="faint">confidence {pct(f.confidence)}</span>
                    {f.evidence.map((e, j) => (
                      <span key={j} className="mono faint">
                        {" "}
                        [{e.kind}: {e.ref}]
                      </span>
                    ))}
                  </li>
                ))}
              </ul>
            )}
            {(result.blockers ?? []).length > 0 && (
              <div className="banner" style={{ marginTop: 10 }}>
                Blockers: {result.blockers!.join("; ")}
              </div>
            )}
          </Card>
        )}
      </div>
      <div className="stack">
        <Card title="Delivery">
          {pr ? (
            <KV
              items={[
                [
                  "Status",
                  <Badge
                    key="s"
                    status={pr.status}
                    label={pr.status === "local" ? "Branch ready (local repository)" : humanise(pr.status)}
                  />,
                ],
                [
                  "Branch",
                  <span key="b" className="mono">
                    {pr.branch}
                  </span>,
                ],
                [
                  "Head",
                  <span key="h" className="mono">
                    {pr.headSha.slice(0, 12)}
                  </span>,
                ],
                [
                  "Pull request",
                  pr.url ? (
                    <a href={pr.url} target="_blank" rel="noreferrer">
                      #{pr.number}
                    </a>
                  ) : (
                    "No remote: patch stored as an artefact"
                  ),
                ],
              ]}
            />
          ) : (
            <Empty>No pull request yet.</Empty>
          )}
        </Card>
        {d.live && (
          <Card title="Live workflow state">
            <KV
              items={[
                ["Phase", humanise(d.live.phase)],
                [
                  "Verification",
                  d.live.verification
                    ? `${d.live.verification.status}: ${d.live.verification.passed} passed, ${d.live.verification.failed} failed`
                    : "not yet",
                ],
                ["Cost so far", usd(d.live.costUsd)],
                ["Pending approvals", String(d.live.pendingApprovals.length)],
                ...(d.live.error ? ([["Error", d.live.error]] as [string, string][]) : []),
              ]}
            />
          </Card>
        )}
        <SimulateCard d={d} />
      </div>
    </div>
  );
}

interface SimResult {
  results: {
    successRate: number;
    durationMinutes: { p50: number; p90: number };
    costUsd: { p50: number; p90: number };
    bottleneckRole: string | null;
    probabilityWithinBudget: number | null;
  };
}

function SimulateCard({ d }: { d: TaskDetail }) {
  const [res, setRes] = useState<SimResult | null>(null);
  const sim = useAction(async () =>
    setRes(await api.post<SimResult>(`/simulation/from-task/${d.task.id}`, { iterations: 2000 })),
  );
  if (!d.subtasks.length || d.task.parentTaskId) return null;
  return (
    <Card title="Forecast" hint="Monte Carlo over this plan, using this workspace's measured agent history.">
      <ErrorBanner error={sim.error} />
      {res ? (
        <KV
          items={[
            ["Success rate", pct(res.results.successRate, 1)],
            [
              "Duration p50 / p90",
              `${Math.round(res.results.durationMinutes.p50)} / ${Math.round(res.results.durationMinutes.p90)} min`,
            ],
            ["Cost p50 / p90", `${usd(res.results.costUsd.p50)} / ${usd(res.results.costUsd.p90)}`],
            ["Within budget", pct(res.results.probabilityWithinBudget)],
            ["Bottleneck", humanise(res.results.bottleneckRole) || "none"],
          ]}
        />
      ) : (
        <button disabled={sim.busy} onClick={() => void sim.run()}>
          {sim.busy ? "Simulating..." : "Run 2,000 simulations"}
        </button>
      )}
      <p className="faint" style={{ marginBottom: 0 }}>
        An estimate from past runs, not a promise.
      </p>
    </Card>
  );
}

function Timeline({ d }: { d: TaskDetail }) {
  const [hideNoise, setHideNoise] = useState(true);
  const noisy = new Set(["model.request.completed", "tool.invoked", "agent.output.validated"]);
  const rows = d.timeline.filter((e) => !hideNoise || !noisy.has(e.eventType));
  const t = titles(d);
  return (
    <Card
      title="Timeline"
      hint="Every state change, decision and action, from the append-only event log."
      action={
        <label className="row small">
          <input type="checkbox" checked={hideNoise} onChange={(e) => setHideNoise(e.target.checked)} /> Hide
          model and tool calls
        </label>
      }
    >
      <ul className="timeline">
        {rows.map((e) => (
          <li key={e.id}>
            <span className="t">{stamp(e.occurredAt).split(", ").at(-1)}</span>
            <span className={`dot ${eventTone(e.eventType)}`} />
            <span>
              {describeEvent(e)}
              <div className="faint">
                {humanise(e.eventType)}
                {e.taskId && e.taskId !== d.task.id ? ` · ${t[e.taskId] ?? short(e.taskId)}` : ""}
              </div>
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Runs({ runs, titles: t }: { runs: AgentRun[]; titles: Record<string, string> }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card
      title="Agent runs"
      hint="Each run is one bounded attempt by one agent version, with its validated structured result."
    >
      <DataTable
        rows={runs}
        rowKey={(r) => r.id}
        empty="No agent has run yet."
        columns={[
          {
            key: "a",
            label: "Agent",
            render: (r) => <Link href={`/workforce/${r.agentSlug}`}>{r.agentName}</Link>,
          },
          { key: "v", label: "Version", num: true, render: (r) => `v${r.agentVersion}` },
          { key: "t", label: "Task", render: (r) => t[r.taskId] ?? short(r.taskId) },
          { key: "s", label: "Outcome", render: (r) => <Badge status={r.outcome ?? r.status} /> },
          { key: "st", label: "Steps / tools", num: true, render: (r) => `${r.steps} / ${r.toolCalls}` },
          {
            key: "tok",
            label: "Tokens in / out",
            num: true,
            render: (r) => `${num(r.inputTokens)} / ${num(r.outputTokens)}`,
          },
          { key: "c", label: "Cost", num: true, render: (r) => usd(r.costUsd) },
          {
            key: "conf",
            label: "Confidence",
            num: true,
            render: (r) => (r.confidence != null ? pct(r.confidence) : ""),
          },
          {
            key: "x",
            label: "",
            render: (r) => (
              <button className="small" onClick={() => setOpen(open === r.id ? null : r.id)}>
                {open === r.id ? "Hide" : "Result"}
              </button>
            ),
          },
        ]}
      />
      {open && (
        <div style={{ marginTop: 12 }}>
          {(() => {
            const r = runs.find((x) => x.id === open)!;
            return (
              <>
                {r.error && <div className="banner error">{r.error}</div>}
                <p>{r.result?.summary}</p>
                <pre>{JSON.stringify(r.result, null, 2)}</pre>
              </>
            );
          })()}
        </div>
      )}
    </Card>
  );
}

function Tools({ d }: { d: TaskDetail }) {
  return (
    <Card
      title="Tool calls"
      hint="Every call went through the tool gateway: schema validation, permission check, audit. Denied calls are listed too."
    >
      <DataTable
        rows={d.toolInvocations}
        rowKey={(r) => r.id}
        empty="No tool calls."
        columns={[
          { key: "w", label: "When", render: (r) => stamp(r.createdAt).split(", ").at(-1) },
          { key: "t", label: "Tool", render: (r) => <span className="mono">{r.tool}</span> },
          {
            key: "a",
            label: "Arguments",
            render: (r) => <span className="mono small">{JSON.stringify(r.args).slice(0, 90)}</span>,
          },
          {
            key: "d",
            label: "Decision",
            render: (r) => (
              <Badge
                status={r.decision}
                label={`${humanise(r.decision)}${r.rule && r.rule !== "allow" ? ` (${r.rule})` : ""}`}
              />
            ),
          },
          { key: "s", label: "Status", render: (r) => <Badge status={r.status} /> },
          { key: "c", label: "Cached", render: (r) => (r.cached ? "yes" : "") },
          { key: "ms", label: "Time", num: true, render: (r) => duration(r.durationMs) },
          {
            key: "r",
            label: "Result",
            render: (r) => (
              <span className="small muted" title={r.resultSummary}>
                {r.resultSummary.split("\n")[0]?.slice(0, 80)}
              </span>
            ),
          },
        ]}
      />
    </Card>
  );
}

function Tests({ d }: { d: TaskDetail }) {
  return (
    <Card
      title="Test runs"
      hint="Run inside the sandbox against the task branch. Results are parsed from the runner, not reported by an agent."
    >
      <DataTable
        rows={d.testRuns}
        rowKey={(r) => r.id}
        empty="No tests have run."
        columns={[
          { key: "w", label: "When", render: (r) => when(r.createdAt) },
          { key: "s", label: "Status", render: (r) => <Badge status={r.status} /> },
          { key: "c", label: "Command", render: (r) => <span className="mono">{r.command}</span> },
          { key: "p", label: "Passed", num: true, render: (r) => r.passed },
          { key: "f", label: "Failed", num: true, render: (r) => r.failed },
          { key: "sk", label: "Skipped", num: true, render: (r) => r.skipped },
          { key: "d", label: "Duration", num: true, render: (r) => duration(r.durationMs) },
          {
            key: "sha",
            label: "Commit",
            render: (r) => <span className="mono">{r.commitSha.slice(0, 10)}</span>,
          },
          {
            key: "x",
            label: "Failures",
            render: (r) => <span className="small">{r.failures.map((f) => f.name).join(", ")}</span>,
          },
        ]}
      />
    </Card>
  );
}

function Review({ d }: { d: TaskDetail }) {
  return (
    <div className="stack">
      <Card title="Review findings" hint="Raised by an independent reviewer that did not write the change.">
        <DataTable
          rows={d.reviewFindings}
          rowKey={(r) => r.id}
          empty="No findings recorded."
          columns={[
            { key: "s", label: "Severity", render: (r) => <Badge status={r.severity} /> },
            {
              key: "f",
              label: "Location",
              render: (r) => (
                <span className="mono">{r.file ? `${r.file}${r.line ? `:${r.line}` : ""}` : ""}</span>
              ),
            },
            { key: "m", label: "Finding", render: (r) => r.message },
          ]}
        />
      </Card>
      <Card title="Approvals">
        <DataTable
          rows={d.approvals}
          rowKey={(a) => a.id}
          empty="No approvals requested."
          columns={[
            {
              key: "a",
              label: "Request",
              render: (a) => <Link href={`/approvals?id=${a.id}`}>{a.summary}</Link>,
            },
            { key: "act", label: "Action", render: (a) => <span className="mono">{a.action}</span> },
            { key: "s", label: "Status", render: (a) => <Badge status={a.status} /> },
            { key: "r", label: "Reason", render: (a) => <span className="small muted">{a.reason}</span> },
            { key: "w", label: "Decided", render: (a) => when(a.decidedAt) },
          ]}
        />
      </Card>
    </div>
  );
}

function Artefacts({ d }: { d: TaskDetail }) {
  const [open, setOpen] = useState<string | null>(null);
  const art = useApi<Artefact>(open ? `/artefacts/${open}` : null);
  return (
    <div className="stack">
      <Card
        title="Artefacts"
        hint="Patches, notes and reports produced by the work. Stored with the task, redacted before storage."
      >
        <DataTable
          rows={d.artefacts}
          rowKey={(a) => a.id}
          empty="No artefacts."
          columns={[
            { key: "n", label: "Name", render: (a) => <span className="mono">{a.name}</span> },
            { key: "k", label: "Kind", render: (a) => humanise(a.kind) },
            { key: "b", label: "Size", num: true, render: (a) => `${num(a.bytes)} B` },
            { key: "w", label: "Created", render: (a) => when(a.createdAt) },
            {
              key: "x",
              label: "",
              render: (a) => (
                <button className="small" onClick={() => setOpen(open === a.id ? null : a.id)}>
                  {open === a.id ? "Hide" : "View"}
                </button>
              ),
            },
          ]}
        />
      </Card>
      {open && art.data && (
        <Card title={art.data.name}>
          {art.data.kind === "patch" ? <Diff text={art.data.content ?? ""} /> : <pre>{art.data.content}</pre>}
        </Card>
      )}
    </div>
  );
}
