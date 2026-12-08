"use client";
import { useState, type FormEvent } from "react";
import { Columns, HBars } from "@/components/charts";
import { roleAtLeast, useMe } from "@/components/shell";
import {
  Badge,
  Card,
  DataTable,
  ErrorBanner,
  Field,
  Gate,
  PageHead,
  Stat,
  Tabs,
  Toggle,
} from "@/components/ui";
import { api } from "@/lib/api";
import { duration, humanise, num, pct, short, usd, when } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import type { IntelligenceSummary, Page, Project } from "@/lib/types";

interface Policy {
  id: string;
  name: string;
  workloadClass: string;
  tiers: { provider: string; model: string; maxCostPerCallUsd?: number }[];
  fallbacks: { provider: string; model: string }[];
  effectiveFrom: string;
  effectiveTo: string | null;
  evaluationScore: number | null;
  createdBy: string;
}
interface Recommendation {
  key: string;
  title: string;
  area: string;
  detail: string;
  evidence: Record<string, unknown>;
  expectedSavingsUsd: number | null;
}
interface ModelRequest {
  id: string;
  taskId: string | null;
  purpose: string;
  workloadClass: string;
  provider: string;
  model: string;
  escalationLevel: number;
  status: string;
  cacheHit: boolean;
  cacheType: string | null;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  savedUsd: number;
  latencyMs: number;
  createdAt: string;
}

type TabKey = "costs" | "routing" | "requests" | "recommendations";

export default function IntelligencePage() {
  const [tab, setTab] = useState<TabKey>("costs");
  return (
    <>
      <PageHead title="Intelligence and cost">
        Every model call goes through one gateway: routing by workload class, escalation only on measured
        failure, exact and semantic caching, budgets enforced before the call. The headline is cost per
        delivered outcome, not tokens.
      </PageHead>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "costs", label: "Costs" },
          { key: "routing", label: "Routing policies" },
          { key: "requests", label: "Model requests" },
          { key: "recommendations", label: "Recommendations" },
        ]}
      />
      {tab === "costs" && <Costs />}
      {tab === "routing" && <Routing />}
      {tab === "requests" && <Requests />}
      {tab === "recommendations" && <Recommendations />}
    </>
  );
}

function Costs() {
  const [days, setDays] = useState(30);
  const [projectId, setProjectId] = useState("");
  const projects = useApi<Project[]>("/projects");
  const s = useApi<IntelligenceSummary>(
    `/intelligence/summary?days=${days}${projectId ? `&projectId=${projectId}` : ""}`,
    { live: (e) => e.eventType === "workflow.completed" },
  );
  return (
    <>
      <div className="row" style={{ marginBottom: 12 }}>
        {[7, 30, 90].map((d) => (
          <button key={d} className={d === days ? "primary small" : "small"} onClick={() => setDays(d)}>
            {d} days
          </button>
        ))}
        <select
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
          aria-label="Project"
          style={{ marginLeft: "auto" }}
        >
          <option value="">All projects</option>
          {(projects.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <Gate {...s} what="Loading costs">
        {(d) => {
          const t = d.totals;
          const o = d.outcomes;
          return (
            <div className="stack">
              {d.providerMode === "scripted" && (
                <div className="banner">
                  These figures come from the scripted demo provider, priced as if it were a small model. They
                  show the accounting, not real model spend.
                </div>
              )}
              {t.unpriced > 0 && (
                <div className="banner">
                  {t.unpriced} requests have no price on record, so totals are understated. Add the model to
                  the pricing table.
                </div>
              )}
              <div className="grid cols-4">
                <Stat
                  label="Cost per delivered workflow"
                  value={
                    o.costPerSuccessfulWorkflowUsd != null ? usd(o.costPerSuccessfulWorkflowUsd) : "none yet"
                  }
                  sub={`${o.workflowsDelivered} delivered of ${o.workflowsDelivered + o.workflowsNotDelivered} closed`}
                />
                <Stat
                  label="Spend on undelivered work"
                  value={usd(o.wastedSpendUsd)}
                  sub="Failed, rejected or cancelled workflows"
                />
                <Stat
                  label="Total model spend"
                  value={usd(t.costUsd)}
                  sub={`${num(t.requests)} requests · ${num(t.inputTokens)} in / ${num(t.outputTokens)} out tokens`}
                />
                <Stat
                  label="Saved by caching"
                  value={usd(t.savedUsd)}
                  sub={`${pct(t.cacheHitRate, 1)} hit rate · ${t.exactHits} exact, ${t.semanticHits} semantic · ${num(t.cacheReadTokens)} prompt-cache tokens`}
                />
              </div>
              <div className="grid cols-4">
                <Stat
                  label="Cost per completed task"
                  value={o.costPerCompletedTaskUsd != null ? usd(o.costPerCompletedTaskUsd) : "none yet"}
                  sub={`${o.tasksCompleted} tasks completed`}
                />
                <Stat
                  label="Escalation rate"
                  value={pct(t.escalationRate, 1)}
                  sub={`${t.escalations} calls moved to a stronger tier`}
                />
                <Stat label="Failures" value={num(t.failures)} sub="Provider or validation failures" />
                <Stat
                  label="Average latency"
                  value={duration(Math.round(t.avgLatencyMs))}
                  sub="Per model call, cache hits included"
                />
              </div>
              <Card title="Spend per day" hint="Hover a column for the exact figure.">
                <Columns
                  ariaLabel="Model spend per day"
                  points={dailySeries(d.byDay, days)}
                  format={(n) => usd(n, n < 1 ? 3 : 2)}
                />
              </Card>
              <div className="grid cols-2">
                <Card title="By model">
                  <HBars
                    rows={d.byModel}
                    value={(r) => Number(r.costUsd ?? 0)}
                    label={(r) => `${r.provider}/${r.model}`}
                    format={(n) => usd(n)}
                    detail={(r) =>
                      `${r.requests} requests, ${r.cacheHits} cache hits, ${r.escalations} escalations`
                    }
                  />
                </Card>
                <Card title="By agent">
                  <HBars
                    rows={d.byAgent}
                    value={(r) => Number(r.costUsd ?? 0)}
                    label={(r) => r.agentName ?? "Unattributed"}
                    format={(n) => usd(n)}
                    detail={(r) => `${r.requests} requests`}
                  />
                </Card>
                <Card title="By workload class">
                  <HBars
                    rows={d.byWorkload}
                    value={(r) => Number(r.costUsd ?? 0)}
                    label={(r) => humanise(r.workloadClass)}
                    format={(n) => usd(n)}
                    detail={(r) => `${r.requests} requests`}
                  />
                </Card>
                <Card title="By project" hint="Against monthly budget">
                  <DataTable
                    rows={d.byProject}
                    rowKey={(r) => r.projectId ?? "none"}
                    columns={[
                      { key: "p", label: "Project", render: (r) => r.projectName ?? "No project" },
                      { key: "c", label: "Spend", num: true, render: (r) => usd(r.costUsd) },
                      {
                        key: "b",
                        label: "Budget",
                        num: true,
                        render: (r) => (r.budget != null ? usd(r.budget, 0) : ""),
                      },
                      { key: "r", label: "Requests", num: true, render: (r) => num(r.requests) },
                      { key: "h", label: "Cache hits", num: true, render: (r) => num(r.cacheHits) },
                    ]}
                  />
                </Card>
              </div>
            </div>
          );
        }}
      </Gate>
    </>
  );
}

function Routing() {
  const me = useMe();
  const policies = useApi<Policy[]>("/intelligence/routing-policies");
  const providers = useApi<{
    providerMode: string;
    providers: { provider: string; healthy: boolean; circuit: string }[];
  }>("/intelligence/providers", { intervalMs: 30_000 });
  const active = (policies.data ?? []).filter((p) => !p.effectiveTo);
  const history = (policies.data ?? []).filter((p) => p.effectiveTo);
  return (
    <div className="stack">
      <Card
        title="Providers"
        hint="Circuit breakers open after repeated failures; requests then use the policy's fallbacks, never a silent substitute."
      >
        <div className="row">
          {(providers.data?.providers ?? []).map((p) => (
            <Badge
              key={p.provider}
              status={p.healthy ? "healthy" : "failed"}
              label={`${p.provider}: ${p.healthy ? "healthy" : "unhealthy"}, circuit ${humanise(p.circuit)}`}
            />
          ))}
        </div>
      </Card>
      <Card
        title="Active routing policies"
        hint="Tier 1 is the default. Later tiers are used only when the cheaper tier failed to produce a valid result. New versions take effect immediately and are kept for audit."
        action={
          roleAtLeast(me.user.role, "admin") ? (
            <Toggle label="New version" buttonClass="primary">
              {(close) => <PolicyForm close={close} onSaved={policies.reload} existing={active} />}
            </Toggle>
          ) : undefined
        }
      >
        <ErrorBanner error={policies.error} />
        <DataTable
          rows={active}
          rowKey={(p) => p.id}
          columns={[
            { key: "w", label: "Workload class", render: (p) => humanise(p.workloadClass) },
            { key: "n", label: "Policy", render: (p) => p.name },
            {
              key: "t",
              label: "Tiers",
              render: (p) => (
                <span className="mono small">
                  {p.tiers.map((t, i) => `${i + 1}. ${t.provider}/${t.model}`).join("  ")}
                </span>
              ),
            },
            {
              key: "f",
              label: "Fallbacks",
              render: (p) => (
                <span className="mono small">
                  {p.fallbacks.map((t) => `${t.provider}/${t.model}`).join(", ") || "none"}
                </span>
              ),
            },
            { key: "e", label: "Since", render: (p) => when(p.effectiveFrom) },
            { key: "by", label: "By", render: (p) => p.createdBy },
          ]}
        />
      </Card>
      {history.length > 0 && (
        <Card title="Superseded versions">
          <DataTable
            rows={history}
            rowKey={(p) => p.id}
            columns={[
              { key: "w", label: "Workload class", render: (p) => humanise(p.workloadClass) },
              { key: "n", label: "Policy", render: (p) => p.name },
              {
                key: "t",
                label: "Tiers",
                render: (p) => (
                  <span className="mono small">
                    {p.tiers.map((t) => `${t.provider}/${t.model}`).join(" > ")}
                  </span>
                ),
              },
              {
                key: "e",
                label: "Effective",
                render: (p) => `${when(p.effectiveFrom)} to ${when(p.effectiveTo)}`,
              },
            ]}
          />
        </Card>
      )}
    </div>
  );
}

function PolicyForm({
  close,
  onSaved,
  existing,
}: {
  close: () => void;
  onSaved: () => void;
  existing: Policy[];
}) {
  const [wc, setWc] = useState("standard_coding");
  const current = existing.find((p) => p.workloadClass === wc);
  const [name, setName] = useState("");
  const [tiers, setTiers] = useState("");
  const [fallbacks, setFallbacks] = useState("");
  const parseRoutes = (s: string) =>
    s
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const [provider, model] = l.split("/");
        return { provider: provider ?? "", model: model ?? "" };
      });
  const save = useAction(async () => {
    await api.post("/intelligence/routing-policies", {
      name: name || `${humanise(wc)} routing`,
      workloadClass: wc,
      tiers: parseRoutes(tiers),
      fallbacks: parseRoutes(fallbacks),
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
        <h2>New routing policy version</h2>
        <ErrorBanner error={save.error} />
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
        <Field label="Name">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={current?.name ?? ""} />
        </Field>
        <Field label="Tiers" hint="One provider/model per line, cheapest first">
          <textarea
            value={tiers}
            onChange={(e) => setTiers(e.target.value)}
            placeholder={
              current?.tiers.map((t) => `${t.provider}/${t.model}`).join("\n") ??
              "anthropic/claude-haiku-5-5\nanthropic/claude-sonnet-5-5"
            }
            required
          />
        </Field>
        <Field label="Fallbacks" hint="Used only if a tier's provider is down. Leave empty for no fallback.">
          <textarea value={fallbacks} onChange={(e) => setFallbacks(e.target.value)} />
        </Field>
        <div className="row">
          <button className="primary" disabled={save.busy}>
            Save version
          </button>
          <button type="button" onClick={close}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}

function Requests() {
  const r = useApi<Page<ModelRequest>>("/intelligence/requests?limit=100", {
    live: (e) => e.eventType === "model.request.completed",
  });
  return (
    <Card title="Recent model requests" hint="One row per call to a provider or cache.">
      <ErrorBanner error={r.error} />
      <DataTable
        rows={r.data?.items ?? []}
        rowKey={(x) => x.id}
        empty="No model requests yet."
        columns={[
          { key: "w", label: "When", render: (x) => when(x.createdAt) },
          { key: "p", label: "Purpose", render: (x) => humanise(x.purpose) },
          { key: "wc", label: "Workload", render: (x) => humanise(x.workloadClass) },
          {
            key: "m",
            label: "Model",
            render: (x) => (
              <span className="mono small">
                {x.provider}/{x.model}
              </span>
            ),
          },
          { key: "e", label: "Tier", num: true, render: (x) => x.escalationLevel + 1 },
          {
            key: "s",
            label: "Status",
            render: (x) => (
              <Badge status={x.status === "succeeded" ? "completed" : x.status} label={humanise(x.status)} />
            ),
          },
          {
            key: "c",
            label: "Cache",
            render: (x) => (x.cacheHit ? <Badge tone="info" label={x.cacheType ?? "hit"} /> : ""),
          },
          {
            key: "t",
            label: "Tokens in / out",
            num: true,
            render: (x) => `${num(x.inputTokens)} / ${num(x.outputTokens)}`,
          },
          {
            key: "cost",
            label: "Cost",
            num: true,
            render: (x) => (x.costUsd != null ? usd(x.costUsd) : "unpriced"),
          },
          { key: "l", label: "Latency", num: true, render: (x) => duration(x.latencyMs) },
          {
            key: "task",
            label: "Task",
            render: (x) => (x.taskId ? <a href={`/tasks/${x.taskId}`}>{short(x.taskId)}</a> : ""),
          },
        ]}
      />
    </Card>
  );
}

function Recommendations() {
  const me = useMe();
  const recs = useApi<Recommendation[]>("/intelligence/recommendations");
  const [proposed, setProposed] = useState<Set<string>>(new Set());
  const propose = useAction(async (r: Recommendation) => {
    await api.post("/intelligence/recommendations/propose", {
      title: r.title,
      area: r.area,
      hypothesis: r.detail,
      evidence: [r.evidence],
      expectedSavingsUsd: r.expectedSavingsUsd,
    });
    setProposed((s) => new Set(s).add(r.key));
  });
  return (
    <div className="stack">
      <div className="banner info">
        The cost analyst works from measured data first: escalation patterns, cache hit rates and budget burn.
        A recommendation becomes a change only through an improvement proposal that a person accepts after
        evaluation.
      </div>
      <ErrorBanner error={recs.error ?? propose.error} />
      {(recs.data ?? []).length === 0 && (
        <Card>
          <div className="empty">No recommendations: nothing in the last 30 days stands out.</div>
        </Card>
      )}
      {(recs.data ?? []).map((r) => (
        <Card
          key={r.key}
          title={r.title}
          hint={humanise(r.area)}
          action={
            r.expectedSavingsUsd != null ? (
              <Badge tone="good" label={`Est. ${usd(r.expectedSavingsUsd)} / month`} />
            ) : undefined
          }
        >
          <p style={{ marginTop: 0 }}>{r.detail}</p>
          <pre>{JSON.stringify(r.evidence, null, 2)}</pre>
          {roleAtLeast(me.user.role, "engineer") && (
            <div style={{ marginTop: 10 }}>
              {proposed.has(r.key) ? (
                <Badge status="proposed" label="Proposed as an improvement" />
              ) : (
                <button disabled={propose.busy} onClick={() => void propose.run(r)}>
                  Propose as an improvement
                </button>
              )}
            </div>
          )}
        </Card>
      ))}
    </div>
  );
}

/** Every day in the window, with zero for days that had no model calls, so gaps read as gaps. */
function dailySeries(
  rows: IntelligenceSummary["byDay"],
  days: number,
): { x: string; y: number; note?: string }[] {
  const byDay = new Map(rows.map((r) => [String(r.day).slice(0, 10), r]));
  const out: { x: string; y: number; note?: string }[] = [];
  const today = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i))
      .toISOString()
      .slice(0, 10);
    const r = byDay.get(day);
    out.push(
      r
        ? { x: day, y: Number(r.costUsd ?? 0), note: `${r.requests} requests, ${r.cacheHits} cache hits` }
        : { x: day, y: 0, note: "no model calls" },
    );
  }
  return out;
}
