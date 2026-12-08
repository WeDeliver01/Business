"use client";
import Link from "next/link";
import { useMemo } from "react";
import { roleAtLeast, useMe } from "@/components/shell";
import { Badge, Card, DataTable, Empty, ErrorBanner, Meter, PageHead, Stat } from "@/components/ui";
import { describeEvent, eventTone } from "@/lib/events";
import { humanise, pct, short, usd, when } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import { useLive, type ForgeEvent } from "@/lib/live";
import type { Approval, IntelligenceSummary, Page, Project, Task } from "@/lib/types";

const ACTIVE = "queued,running,waiting_for_tool,waiting_for_human,blocked,review";

interface Alert {
  id: string;
  kind: string;
  severity: string;
  message: string;
  projectId: string | null;
  createdAt: string;
}

export default function CommandCentre() {
  const me = useMe();
  const canSeeCost = roleAtLeast(me.user.role, "engineer");
  const touchesWork = (e: ForgeEvent) => /^(task|workflow|approval)\./.test(e.eventType);
  const active = useApi<Page<Task>>(`/tasks?status=${ACTIVE}&limit=20`, { live: touchesWork });
  const recentDone = useApi<Page<Task>>(`/tasks?status=completed,failed,rejected,cancelled&limit=8`, {
    live: touchesWork,
  });
  const approvals = useApi<Approval[]>("/approvals?status=pending", {
    live: (e) => e.eventType.startsWith("approval."),
  });
  const projects = useApi<Project[]>("/projects", {
    live: (e) => e.eventType.startsWith("workflow.") || e.eventType.startsWith("project."),
  });
  const summary = useApi<IntelligenceSummary>(canSeeCost ? "/intelligence/summary?days=30" : null, {
    live: (e) => e.eventType === "workflow.completed",
  });
  const alerts = useApi<Alert[]>("/alerts", { intervalMs: 60_000 });
  const initialEvents = useApi<ForgeEvent[]>("/events?limit=60");
  const { recent } = useLive();

  const feed = useMemo(() => {
    const seen = new Set<string>();
    const all = [...recent, ...[...(initialEvents.data ?? [])].reverse()];
    return all.filter((e) => (seen.has(e.eventId) ? false : (seen.add(e.eventId), true))).slice(0, 40);
  }, [recent, initialEvents.data]);

  const projectName = (id: string | null) => projects.data?.find((p) => p.id === id)?.name ?? short(id);
  const monthSpend = (projects.data ?? []).reduce((s, p) => s + Number(p.monthSpendUsd ?? 0), 0);
  const monthBudget = (projects.data ?? []).reduce((s, p) => s + Number(p.monthlyBudgetUsd ?? 0), 0);
  const o = summary.data?.outcomes;

  return (
    <>
      <PageHead
        title="Command Centre"
        action={
          <Link className="button primary" href="/tasks/new">
            New task
          </Link>
        }
      >
        What the workforce is doing, what needs a decision, and what it costs.
      </PageHead>
      <ErrorBanner error={active.error ?? approvals.error ?? projects.error} />
      <div className="grid cols-5" style={{ marginBottom: 14 }}>
        <Stat
          label="Active tasks"
          value={active.data?.items.length ?? "..."}
          sub="Queued, running or waiting"
          href="/tasks"
        />
        <Stat
          label="Awaiting your decision"
          value={approvals.data?.filter((a) => a.canDecide).length ?? "..."}
          sub={`${approvals.data?.length ?? 0} pending in total`}
          href="/approvals"
        />
        <Stat
          label="Spend this month"
          value={usd(monthSpend, 2)}
          sub={`of ${usd(monthBudget, 0)} across projects`}
          href={canSeeCost ? "/intelligence" : undefined}
        />
        <Stat
          label="Cost per delivered workflow"
          value={
            !canSeeCost
              ? "n/a"
              : o?.costPerSuccessfulWorkflowUsd != null
                ? usd(o.costPerSuccessfulWorkflowUsd)
                : "none yet"
          }
          sub={
            o
              ? `${o.workflowsDelivered} delivered, ${o.workflowsNotDelivered} not, 30 days`
              : canSeeCost
                ? "..."
                : "Engineers and above"
          }
          href={canSeeCost ? "/intelligence" : undefined}
        />
        <Stat
          label="Model cache hit rate"
          value={summary.data ? pct(summary.data.totals.cacheHitRate, 1) : "n/a"}
          sub={summary.data ? `${usd(summary.data.totals.savedUsd)} saved, 30 days` : ""}
          href={canSeeCost ? "/intelligence" : undefined}
        />
      </div>

      <div className="grid cols-3">
        <div className="stack span-2">
          <Card
            title="Needs a decision"
            hint="Agents never approve their own work. Each request shows the evidence behind it."
            action={<Link href="/approvals">All approvals</Link>}
          >
            <DataTable
              rows={(approvals.data ?? []).slice(0, 6)}
              rowKey={(a) => a.id}
              empty="Nothing is waiting on a person."
              columns={[
                {
                  key: "a",
                  label: "Request",
                  render: (a) => <Link href={`/approvals?id=${a.id}`}>{a.summary}</Link>,
                },
                { key: "action", label: "Action", render: (a) => <span className="mono">{a.action}</span> },
                { key: "risk", label: "Risk", render: (a) => <Badge status={a.risk} /> },
                { key: "p", label: "Project", render: (a) => projectName(a.projectId) },
                { key: "t", label: "Waiting", render: (a) => when(a.createdAt) },
              ]}
            />
          </Card>
          <Card title="Work in flight" action={<Link href="/tasks">All tasks</Link>}>
            <DataTable
              rows={active.data?.items ?? []}
              rowKey={(t) => t.id}
              empty="No work in flight. Start a task to put the workforce to work."
              columns={[
                {
                  key: "title",
                  label: "Task",
                  render: (t) => <Link href={`/tasks/${t.id}`}>{t.title}</Link>,
                },
                { key: "status", label: "Status", render: (t) => <Badge status={t.status} /> },
                { key: "risk", label: "Risk", render: (t) => <Badge status={t.riskLevel} /> },
                { key: "p", label: "Project", render: (t) => projectName(t.projectId) },
                { key: "spent", label: "Spent", num: true, render: (t) => usd(t.spentUsd) },
                { key: "u", label: "Updated", render: (t) => when(t.updatedAt) },
              ]}
            />
          </Card>
          <Card title="Recently closed">
            <DataTable
              rows={recentDone.data?.items ?? []}
              rowKey={(t) => t.id}
              empty="Nothing has closed yet."
              columns={[
                {
                  key: "title",
                  label: "Task",
                  render: (t) => <Link href={`/tasks/${t.id}`}>{t.title}</Link>,
                },
                { key: "status", label: "Outcome", render: (t) => <Badge status={t.status} /> },
                {
                  key: "reason",
                  label: "Detail",
                  render: (t) => <span className="muted small">{t.statusReason}</span>,
                },
                { key: "spent", label: "Spent", num: true, render: (t) => usd(t.spentUsd) },
                { key: "u", label: "Closed", render: (t) => when(t.updatedAt) },
              ]}
            />
          </Card>
          <Card title="Project budgets" hint="Month to date. Alerts fire at 80% and 100%.">
            {(projects.data ?? []).length === 0 ? (
              <Empty>
                No projects yet. <Link href="/projects">Connect a repository</Link>.
              </Empty>
            ) : (
              <div className="stack" style={{ gap: 10 }}>
                {(projects.data ?? []).map((p) => (
                  <div key={p.id}>
                    <div className="row" style={{ justifyContent: "space-between", marginBottom: 4 }}>
                      <Link href={`/projects/${p.id}`}>{p.name}</Link>
                      <span className="small">
                        {usd(p.monthSpendUsd)} of {usd(p.monthlyBudgetUsd, 0)}
                      </span>
                    </div>
                    <Meter value={Number(p.monthSpendUsd)} max={Number(p.monthlyBudgetUsd)} />
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
        <div className="stack">
          {(alerts.data ?? []).length > 0 && (
            <Card title="Alerts">
              <ul className="timeline">
                {alerts.data!.map((a) => (
                  <li key={a.id}>
                    <span className="t">{when(a.createdAt)}</span>
                    <span className={`dot ${a.severity === "critical" ? "critical" : "warning"}`} />
                    <span>
                      <Badge
                        status={a.severity === "critical" ? "critical" : "pending"}
                        label={humanise(a.kind)}
                      />{" "}
                      {a.message}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card title="Live activity" hint="Streamed as it happens">
            {feed.length === 0 ? (
              <Empty>No activity in the last day.</Empty>
            ) : (
              <div className="feed-scroll">
                <EventList events={feed} projectName={projectName} />
              </div>
            )}
          </Card>
        </div>
      </div>
    </>
  );
}

function EventList({
  events,
  projectName,
}: {
  events: ForgeEvent[];
  projectName: (id: string | null) => string;
}) {
  return (
    <ul className="timeline">
      {events.map((e) => (
        <li key={e.eventId}>
          <span className="t">{when(e.occurredAt)}</span>
          <span className={`dot ${eventTone(e.eventType)}`} />
          <span>
            {e.taskId ? <Link href={`/tasks/${e.taskId}`}>{describeEvent(e)}</Link> : describeEvent(e)}
            <div className="faint">
              {humanise(e.eventType)}
              {e.projectId ? ` · ${projectName(e.projectId)}` : ""}
            </div>
          </span>
        </li>
      ))}
    </ul>
  );
}
