"use client";
import Link from "next/link";
import { useMemo } from "react";
import { roleAtLeast, useMe } from "@/components/shell";
import { AppIcon, Icon, type IconName } from "@/components/icons";
import { Badge, Empty, ErrorBanner, Meter } from "@/components/ui";
import { ALL_APPS, APP_COLOURS } from "@/lib/nav";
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

  const pendingForMe = approvals.data?.filter((a) => a.canDecide) ?? [];
  const inFlight = active.data?.items ?? [];
  const firstName = me.user.name.split(/\s+/)[0] ?? me.user.name;

  return (
    <>
      <section className="hello">
        <h1>
          {greeting()}, {firstName}.
        </h1>
        <p>{headline(inFlight.length, pendingForMe.length)}</p>
        <div className="row">
          <Link className="button primary" href="/tasks/new">
            New task
          </Link>
          {pendingForMe.length > 0 && (
            <Link className="button" href="/approvals">
              Review {pendingForMe.length === 1 ? "decision" : "decisions"}
            </Link>
          )}
        </div>
      </section>
      <ErrorBanner error={active.error ?? approvals.error ?? projects.error} />

      <div className="tiles">
        {(alerts.data ?? []).length > 0 && (
          <div className="tile full">
            <TileHead href="/infrastructure" icon="bolt" color={APP_COLOURS.red} title="Alerts" />
            <ul className="tile-list">
              {alerts.data!.map((a) => (
                <li key={a.id}>
                  <Badge
                    status={a.severity === "critical" ? "critical" : "pending"}
                    label={humanise(a.kind)}
                  />
                  <span className="grow">{a.message}</span>
                  <span className="meta">{when(a.createdAt)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="tile wide">
          <TileHead href="/approvals" icon="check" color={APP_COLOURS.green} title="Needs a decision" />
          {(approvals.data ?? []).length === 0 ? (
            <Empty>Nothing is waiting on a person.</Empty>
          ) : (
            <ul className="tile-list">
              {(approvals.data ?? []).slice(0, 5).map((a) => (
                <li key={a.id}>
                  <div className="grow">
                    <Link className="title" href={`/approvals?id=${a.id}`}>
                      {a.summary}
                    </Link>
                    <span className="meta">
                      {projectName(a.projectId)} · {humanise(a.action)} · waiting {when(a.createdAt)}
                    </span>
                  </div>
                  <Badge status={a.risk} />
                </li>
              ))}
            </ul>
          )}
          <div className="tile-foot faint">
            Agents never approve their own work. Each request carries its evidence.
          </div>
        </div>

        <div className="tile">
          <TileHead
            href={canSeeCost ? "/intelligence" : "/projects"}
            icon="gauge"
            color={APP_COLOURS.ink}
            title="Spend this month"
          />
          <div className="tile-big">{usd(monthSpend, 2)}</div>
          <div className="tile-caption">of {usd(monthBudget, 0)} budgeted across projects</div>
          <div style={{ marginTop: 14 }}>
            <Meter value={monthSpend} max={monthBudget || 1} />
          </div>
          <dl className="kv tile-foot">
            <dt>Per delivered workflow</dt>
            <dd className="num-right">
              {!canSeeCost
                ? "n/a"
                : o?.costPerSuccessfulWorkflowUsd != null
                  ? usd(o.costPerSuccessfulWorkflowUsd)
                  : "none yet"}
            </dd>
            <dt>Delivered, 30 days</dt>
            <dd className="num-right">
              {o ? `${o.workflowsDelivered} of ${o.workflowsDelivered + o.workflowsNotDelivered}` : "n/a"}
            </dd>
            <dt>Cache hit rate</dt>
            <dd className="num-right">{summary.data ? pct(summary.data.totals.cacheHitRate, 1) : "n/a"}</dd>
          </dl>
        </div>

        <div className="tile half">
          <TileHead href="/tasks" icon="list" color={APP_COLOURS.blue} title="In flight" />
          {inFlight.length === 0 ? (
            <Empty>No work in flight. Start a task to put the workforce to work.</Empty>
          ) : (
            <ul className="tile-list">
              {inFlight.slice(0, 6).map((t) => (
                <li key={t.id}>
                  <div className="grow">
                    <Link className="title" href={`/tasks/${t.id}`}>
                      {t.title}
                    </Link>
                    <span className="meta">
                      {projectName(t.projectId)} · {usd(t.spentUsd)} · {when(t.updatedAt)}
                    </span>
                  </div>
                  <Badge status={t.status} />
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="tile half">
          <TileHead href="/tasks" icon="branch" color={APP_COLOURS.sky} title="Recently closed" />
          {(recentDone.data?.items ?? []).length === 0 ? (
            <Empty>Nothing has closed yet.</Empty>
          ) : (
            <ul className="tile-list">
              {(recentDone.data?.items ?? []).slice(0, 6).map((t) => (
                <li key={t.id}>
                  <div className="grow">
                    <Link className="title" href={`/tasks/${t.id}`}>
                      {t.title}
                    </Link>
                    <span className="meta">{t.statusReason ?? projectName(t.projectId)}</span>
                  </div>
                  <Badge status={t.status} />
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="tile wide">
          <TileHead href="/audit" icon="spark" color={APP_COLOURS.orange} title="Live activity" />
          {feed.length === 0 ? (
            <Empty>No activity in the last day.</Empty>
          ) : (
            <div className="feed-scroll">
              <EventList events={feed} projectName={projectName} />
            </div>
          )}
        </div>

        <div className="tile">
          <div className="tile-head">
            <span className="tile-title">Apps</span>
          </div>
          <div className="quick">
            {ALL_APPS.filter((a) => a.href !== "/").map((a) => (
              <Link key={a.href} href={a.href}>
                <AppIcon name={a.icon} color={a.color} size={44} />
                {a.label}
              </Link>
            ))}
          </div>
          {(projects.data ?? []).length > 0 && (
            <div className="tile-foot">
              <h3 style={{ marginBottom: 10 }}>Project budgets</h3>
              <div className="stack" style={{ gap: 12 }}>
                {(projects.data ?? []).map((p) => (
                  <div key={p.id}>
                    <div className="row" style={{ justifyContent: "space-between", marginBottom: 6 }}>
                      <Link href={`/projects/${p.id}`}>{p.name}</Link>
                      <span className="small muted">
                        {usd(p.monthSpendUsd)} of {usd(p.monthlyBudgetUsd, 0)}
                      </span>
                    </div>
                    <Meter value={Number(p.monthSpendUsd)} max={Number(p.monthlyBudgetUsd)} />
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function TileHead({
  href,
  icon,
  color,
  title,
}: {
  href: string;
  icon: IconName;
  color: string;
  title: string;
}) {
  return (
    <Link className="tile-head" href={href}>
      <AppIcon name={icon} color={color} size={28} />
      <span className="tile-title">{title}</span>
      <Icon name="chevron" size={16} className="chev" />
    </Link>
  );
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

function headline(inFlight: number, decisions: number): string {
  const work =
    inFlight === 0
      ? "Nothing is in flight"
      : `${inFlight} ${inFlight === 1 ? "task is" : "tasks are"} in flight`;
  const wait =
    decisions === 0
      ? "nothing is waiting for you."
      : `${decisions} ${decisions === 1 ? "decision is" : "decisions are"} waiting for you.`;
  return `${work}, and ${wait}`;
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
