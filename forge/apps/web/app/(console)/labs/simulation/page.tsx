"use client";
import { useState } from "react";
import { HBars, Range, type Dist } from "@/components/charts";
import { roleAtLeast, useMe } from "@/components/shell";
import { Badge, Card, DataTable, ErrorBanner, Field, KV, PageHead, Tabs } from "@/components/ui";
import { api } from "@/lib/api";
import { duration, humanise, minutes, pct, usd, when } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";

interface SimRun {
  id: string;
  name: string;
  config: {
    iterations: number;
    budgetUsd?: number;
    deadlineMinutes?: number;
    roles: { role: string; concurrency: number }[];
    tasks: { id: string; title?: string; role: string }[];
  };
  results: {
    successRate: number;
    durationMinutes: Dist;
    costUsd: Dist;
    probabilityWithinBudget: number | null;
    probabilityWithinDeadline: number | null;
    roleUtilisation: Record<string, number>;
    queueWaitMinutes: Record<string, number>;
    criticalPathFrequency: Record<string, number>;
    bottleneckRole: string | null;
    approvalWaitShare: number;
  };
  seed: number;
  createdAt: string;
}

const EXAMPLE = {
  name: "Feature with review and approval",
  iterations: 2000,
  seed: 7,
  budgetUsd: 4,
  deadlineMinutes: 480,
  humanApprovalMinutes: { p50: 60, p90: 480 },
  roles: [
    { role: "backend-engineer", concurrency: 1 },
    { role: "frontend-engineer", concurrency: 1 },
    { role: "qa-engineer", concurrency: 1 },
    { role: "code-reviewer", concurrency: 1 },
  ],
  tasks: [
    {
      id: "api",
      role: "backend-engineer",
      durationMinutes: { p50: 40, p90: 120 },
      costUsd: { mean: 0.8, sd: 0.4 },
      failureRate: 0.08,
      reworkRate: 0.2,
    },
    {
      id: "ui",
      role: "frontend-engineer",
      durationMinutes: { p50: 35, p90: 100 },
      costUsd: { mean: 0.6, sd: 0.3 },
      dependsOn: ["api"],
    },
    {
      id: "tests",
      role: "qa-engineer",
      durationMinutes: { p50: 20, p90: 60 },
      costUsd: { mean: 0.3, sd: 0.1 },
      dependsOn: ["api"],
    },
    {
      id: "review",
      role: "code-reviewer",
      durationMinutes: { p50: 10, p90: 30 },
      costUsd: { mean: 0.2, sd: 0.05 },
      dependsOn: ["ui", "tests"],
      approvalRequired: true,
    },
  ],
};

type TabKey = "runs" | "workforce" | "routing";

export default function SimulationPage() {
  const [tab, setTab] = useState<TabKey>("runs");
  const runs = useApi<SimRun[]>("/simulation/runs");
  return (
    <>
      <PageHead title="Simulation lab">
        Monte Carlo forecasts of plans and staffing, and what-if analysis of routing policies against measured
        model history. Results are estimates with their spread, seeded so they can be reproduced.
      </PageHead>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "runs", label: "Past runs" },
          { key: "workforce", label: "Workforce scenario" },
          { key: "routing", label: "Routing what-if" },
        ]}
      />
      <ErrorBanner error={runs.error} />
      {tab === "runs" && (
        <div className="stack">
          {(runs.data ?? []).length === 0 && (
            <Card>
              <div className="empty">
                No simulations yet. Run a scenario, or forecast a planned task from its page.
              </div>
            </Card>
          )}
          {(runs.data ?? []).map((r) => (
            <SimResult key={r.id} run={r} />
          ))}
        </div>
      )}
      {tab === "workforce" && (
        <Workforce
          onRan={() => {
            runs.reload();
            setTab("runs");
          }}
        />
      )}
      {tab === "routing" && <Routing />}
    </>
  );
}

function SimResult({ run: r }: { run: SimRun }) {
  const x = r.results;
  const maxDur = x.durationMinutes.p99 * 1.05;
  const maxCost = x.costUsd.p99 * 1.05;
  const util = Object.entries(x.roleUtilisation).sort((a, b) => b[1] - a[1]);
  const titles = new Map(r.config.tasks.map((t) => [t.id, t.title ?? t.id]));
  return (
    <Card
      title={r.name}
      hint={`${r.config.iterations} iterations · seed ${r.seed} · ${when(r.createdAt)}`}
      action={
        <Badge
          tone={x.successRate >= 0.9 ? "good" : x.successRate >= 0.7 ? "warning" : "critical"}
          label={`${pct(x.successRate, 1)} succeed`}
        />
      }
    >
      <div className="grid cols-2">
        <div className="stack" style={{ gap: 12 }}>
          <div>
            <h3 style={{ marginBottom: 6 }}>Duration</h3>
            <Range d={x.durationMinutes} max={maxDur} format={minutes} />
          </div>
          <div>
            <h3 style={{ marginBottom: 6 }}>Cost</h3>
            <Range d={x.costUsd} max={maxCost} format={(n) => usd(n, 2)} />
          </div>
          <KV
            items={[
              [
                "Within budget",
                x.probabilityWithinBudget != null
                  ? `${pct(x.probabilityWithinBudget)} (budget ${usd(r.config.budgetUsd ?? 0, 2)})`
                  : "no budget set",
              ],
              [
                "Within deadline",
                x.probabilityWithinDeadline != null
                  ? `${pct(x.probabilityWithinDeadline)} (deadline ${minutes(r.config.deadlineMinutes ?? 0)})`
                  : "no deadline set",
              ],
              ["Bottleneck", x.bottleneckRole ? humanise(x.bottleneckRole) : "none"],
              ["Time waiting on approvals", pct(x.approvalWaitShare)],
            ]}
          />
        </div>
        <div className="stack" style={{ gap: 12 }}>
          <div>
            <h3 style={{ marginBottom: 6 }}>Role utilisation</h3>
            <HBars
              rows={util}
              value={(u) => u[1]}
              label={(u) => humanise(u[0])}
              format={(n) => pct(n)}
              detail={(u) => `Queue wait ${minutes(x.queueWaitMinutes[u[0]] ?? 0)}`}
            />
          </div>
          <div>
            <h3 style={{ marginBottom: 6 }}>On the critical path</h3>
            <HBars
              rows={Object.entries(x.criticalPathFrequency).sort((a, b) => b[1] - a[1])}
              value={(u) => u[1]}
              label={(u) => titles.get(u[0]) ?? u[0]}
              format={(n) => pct(n)}
            />
          </div>
        </div>
      </div>
    </Card>
  );
}

function Workforce({ onRan }: { onRan: () => void }) {
  const me = useMe();
  const [text, setText] = useState(JSON.stringify(EXAMPLE, null, 2));
  const run = useAction(async () => {
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error("The scenario is not valid JSON");
    }
    await api.post("/simulation/workforce", body);
    onRan();
  });
  return (
    <Card
      title="Workforce scenario"
      hint="Tasks with p50/p90 durations, cost, failure and rework rates and dependencies; roles with concurrency. Change concurrency to see where the queue moves."
    >
      <ErrorBanner error={run.error} />
      <textarea
        className="mono"
        style={{ width: "100%", minHeight: 420 }}
        value={text}
        onChange={(e) => setText(e.target.value)}
        spellCheck={false}
      />
      {roleAtLeast(me.user.role, "engineer") && (
        <div className="row" style={{ marginTop: 10 }}>
          <button className="primary" disabled={run.busy} onClick={() => void run.run()}>
            {run.busy ? "Simulating..." : "Run simulation"}
          </button>
          <button onClick={() => setText(JSON.stringify(EXAMPLE, null, 2))}>Reset example</button>
        </div>
      )}
    </Card>
  );
}

interface RoutingResult {
  workloadClass: string;
  ranked: {
    name: string;
    meetsQuality: boolean;
    estimate: {
      tiers: string[];
      expectedCostUsd: number;
      expectedLatencyMs: number;
      successRate: number;
      tierShare: Record<string, number>;
      lowConfidence: boolean;
    };
  }[];
  note: string;
}

function Routing() {
  const [wc, setWc] = useState("standard_coding");
  const [minSuccess, setMinSuccess] = useState(0.95);
  const [candidates, setCandidates] = useState(
    "Cheap first: anthropic/claude-haiku-5-5, anthropic/claude-sonnet-5-5\nBalanced: anthropic/claude-sonnet-5-5, anthropic/claude-opus-5-5\nScripted: scripted/scripted-small, scripted/scripted-medium",
  );
  const [res, setRes] = useState<RoutingResult | null>(null);
  const run = useAction(async () => {
    const parsed = candidates
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [name, rest] = l.includes(":")
          ? [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 1)]
          : [l, l];
        return {
          name: name!.trim(),
          tiers: rest!
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean)
            .map((t) => ({ provider: t.split("/")[0]!, model: t.split("/")[1] ?? "" })),
        };
      });
    setRes(
      await api.post<RoutingResult>("/simulation/routing", {
        workloadClass: wc,
        minSuccessRate: minSuccess,
        candidates: parsed,
      }),
    );
  });
  return (
    <div className="grid cols-3">
      <Card title="Candidates" hint="One per line: name, then tiers cheapest first.">
        <div className="form">
          <ErrorBanner error={run.error} />
          <Field label="Workload class">
            <select value={wc} onChange={(e) => setWc(e.target.value)}>
              {["deterministic", "routine", "standard_coding", "complex_reasoning", "security_sensitive"].map(
                (w) => (
                  <option key={w} value={w}>
                    {humanise(w)}
                  </option>
                ),
              )}
            </select>
          </Field>
          <Field label="Minimum success rate">
            <input
              type="number"
              min={0}
              max={1}
              step={0.01}
              value={minSuccess}
              onChange={(e) => setMinSuccess(Number(e.target.value))}
            />
          </Field>
          <Field label="Candidate policies">
            <textarea
              className="mono"
              style={{ minHeight: 140 }}
              value={candidates}
              onChange={(e) => setCandidates(e.target.value)}
            />
          </Field>
          <button className="primary" disabled={run.busy} onClick={() => void run.run()}>
            Compare
          </button>
        </div>
      </Card>
      <Card title="Ranking" hint="Cheapest first among the candidates that keep quality." className="span-2">
        {res ? (
          <>
            <DataTable
              rows={res.ranked}
              rowKey={(r) => r.name}
              columns={[
                { key: "n", label: "Policy", render: (r) => r.name },
                {
                  key: "t",
                  label: "Tiers",
                  render: (r) => <span className="mono small">{r.estimate.tiers.join(" > ")}</span>,
                },
                {
                  key: "q",
                  label: "Quality",
                  render: (r) =>
                    r.meetsQuality ? (
                      <Badge status="passed" label="Meets bar" />
                    ) : (
                      <Badge status="failed" label="Below bar" />
                    ),
                },
                { key: "s", label: "Success", num: true, render: (r) => pct(r.estimate.successRate, 1) },
                {
                  key: "c",
                  label: "Expected cost / call",
                  num: true,
                  render: (r) => usd(r.estimate.expectedCostUsd),
                },
                {
                  key: "l",
                  label: "Latency",
                  num: true,
                  render: (r) => duration(r.estimate.expectedLatencyMs),
                },
                {
                  key: "lc",
                  label: "Evidence",
                  render: (r) =>
                    r.estimate.lowConfidence ? (
                      <Badge status="pending" label="Thin: under 30 samples" />
                    ) : (
                      <Badge status="verified" label="Measured" />
                    ),
                },
              ]}
            />
            <p className="faint">{res.note}</p>
          </>
        ) : (
          <div className="empty">Compare candidates to see the ranking.</div>
        )}
      </Card>
    </div>
  );
}
