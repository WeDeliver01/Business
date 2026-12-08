"use client";
import Link from "next/link";
import { useState } from "react";
import { Badge, Card, DataTable, ErrorBanner, PageHead, Tabs } from "@/components/ui";
import { api } from "@/lib/api";
import { describeEvent, eventTone } from "@/lib/events";
import { duration, humanise, short, stamp } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import type { EventRow, Page, ToolInvocation } from "@/lib/types";

type TabKey = "events" | "tools";

export default function AuditPage() {
  const [tab, setTab] = useState<TabKey>("events");
  return (
    <>
      <PageHead title="Audit">
        The append-only record of every state change, decision and tool call. Nothing here can be edited or
        deleted, including by FORGE itself. Reviewers and above can read it.
      </PageHead>
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { key: "events", label: "Events" },
          { key: "tools", label: "Tool calls" },
        ]}
      />
      {tab === "events" ? <Events /> : <Tools />}
    </>
  );
}

function usePaged<T extends { id: string }>(base: string) {
  const first = useApi<Page<T>>(base);
  const [more, setMore] = useState<{ base: string; items: T[]; cursor: string | null }>({
    base,
    items: [],
    cursor: null,
  });
  const extra = more.base === base ? more : { base, items: [], cursor: null };
  const next = extra.items.length ? extra.cursor : (first.data?.nextCursor ?? null);
  async function loadMore() {
    if (!next) return;
    const p = await api.get<Page<T>>(`${base}${base.includes("?") ? "&" : "?"}cursor=${next}`);
    setMore({ base, items: [...extra.items, ...p.items], cursor: p.nextCursor });
  }
  return { rows: [...(first.data?.items ?? []), ...extra.items], error: first.error, next, loadMore };
}

function Events() {
  const [type, setType] = useState("");
  const [actor, setActor] = useState("");
  const qs = new URLSearchParams({
    limit: "100",
    ...(type ? { type } : {}),
    ...(actor ? { actorType: actor } : {}),
  }).toString();
  const p = usePaged<EventRow>(`/audit/events?${qs}`);
  return (
    <Card
      action={
        <div className="row">
          <select value={actor} onChange={(e) => setActor(e.target.value)} aria-label="Actor">
            <option value="">Any actor</option>
            <option value="user">People</option>
            <option value="agent">Agents</option>
            <option value="system">System</option>
          </select>
          <select value={type} onChange={(e) => setType(e.target.value)} aria-label="Event type">
            <option value="">Any event</option>
            {[
              "approval.requested,approval.granted,approval.rejected",
              "audit.policy.denied",
              "task.created,task.completed,task.failed",
              "pull_request.opened",
              "agent.output.rejected",
              "memory.recorded,memory.verified",
              "project.created,project.updated",
            ].map((t) => (
              <option key={t} value={t}>
                {t.split(",").map(humanise).join(" / ")}
              </option>
            ))}
          </select>
        </div>
      }
    >
      <ErrorBanner error={p.error} />
      <DataTable
        rows={p.rows}
        rowKey={(e) => e.id}
        empty="No events match."
        columns={[
          { key: "w", label: "When", render: (e) => <span className="small">{stamp(e.occurredAt)}</span> },
          {
            key: "t",
            label: "Event",
            render: (e) => <Badge tone={eventTone(e.eventType) as "good"} label={e.eventType} />,
          },
          { key: "a", label: "Actor", render: (e) => `${e.actor.name ?? e.actor.id} (${e.actor.type})` },
          { key: "d", label: "What happened", render: (e) => describeEvent(e) },
          {
            key: "task",
            label: "Task",
            render: (e) => (e.taskId ? <Link href={`/tasks/${e.taskId}`}>{short(e.taskId)}</Link> : ""),
          },
          {
            key: "data",
            label: "Data",
            render: (e) => (
              <span className="mono small" title={JSON.stringify(e.data)}>
                {JSON.stringify(e.data).slice(0, 70)}
              </span>
            ),
          },
        ]}
      />
      {p.next && (
        <div style={{ textAlign: "center", marginTop: 10 }}>
          <button onClick={() => void p.loadMore()}>Load older</button>
        </div>
      )}
    </Card>
  );
}

function Tools() {
  const [decision, setDecision] = useState("");
  const p = usePaged<ToolInvocation>(
    `/audit/tool-invocations?limit=100${decision ? `&decision=${decision}` : ""}`,
  );
  return (
    <Card
      action={
        <select value={decision} onChange={(e) => setDecision(e.target.value)} aria-label="Decision">
          <option value="">Any decision</option>
          <option value="allowed">Allowed</option>
          <option value="denied">Denied</option>
          <option value="awaiting_approval">Awaiting approval</option>
        </select>
      }
    >
      <ErrorBanner error={p.error} />
      <DataTable
        rows={p.rows}
        rowKey={(r) => r.id}
        empty="No tool calls match."
        columns={[
          { key: "w", label: "When", render: (r) => <span className="small">{stamp(r.createdAt)}</span> },
          { key: "t", label: "Tool", render: (r) => <span className="mono">{r.tool}</span> },
          {
            key: "d",
            label: "Decision",
            render: (r) => (
              <Badge
                status={r.decision}
                label={`${humanise(r.decision)}${r.rule && r.rule !== "allow" ? `: ${r.rule}` : ""}`}
              />
            ),
          },
          { key: "r", label: "Risk", render: (r) => <Badge status={r.risk} /> },
          { key: "s", label: "Status", render: (r) => <Badge status={r.status} /> },
          {
            key: "a",
            label: "Arguments",
            render: (r) => <span className="mono small">{JSON.stringify(r.args).slice(0, 80)}</span>,
          },
          { key: "ms", label: "Time", num: true, render: (r) => duration(r.durationMs) },
          {
            key: "task",
            label: "Task",
            render: (r) => <Link href={`/tasks/${r.taskId}`}>{short(r.taskId)}</Link>,
          },
        ]}
      />
      {p.next && (
        <div style={{ textAlign: "center", marginTop: 10 }}>
          <button onClick={() => void p.loadMore()}>Load older</button>
        </div>
      )}
    </Card>
  );
}
