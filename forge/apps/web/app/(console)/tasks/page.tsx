"use client";
import Link from "next/link";
import { useState } from "react";
import { Badge, Card, DataTable, ErrorBanner, PageHead } from "@/components/ui";
import { api } from "@/lib/api";
import { humanise, short, usd, when } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import type { Page, Project, Task } from "@/lib/types";

const FILTERS: { key: string; label: string; status: string }[] = [
  {
    key: "open",
    label: "Open",
    status: "queued,running,waiting_for_tool,waiting_for_human,blocked,review,ready,draft",
  },
  { key: "done", label: "Completed", status: "completed" },
  { key: "stopped", label: "Failed or stopped", status: "failed,rejected,cancelled" },
  { key: "all", label: "All", status: "" },
];

export default function TasksPage() {
  const [filter, setFilter] = useState("open");
  const [projectId, setProjectId] = useState("");
  const [extra, setExtra] = useState<Task[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const f = FILTERS.find((x) => x.key === filter)!;
  const qs = new URLSearchParams({
    limit: "50",
    ...(f.status ? { status: f.status } : {}),
    ...(projectId ? { projectId } : {}),
  }).toString();
  const tasks = useApi<Page<Task>>(`/tasks?${qs}`, { live: (e) => /^(task|workflow)\./.test(e.eventType) });
  const projects = useApi<Project[]>("/projects");
  const name = (id: string) => projects.data?.find((p) => p.id === id)?.name ?? short(id);
  const rows = [...(tasks.data?.items ?? []), ...extra];
  const next = extra.length ? cursor : (tasks.data?.nextCursor ?? null);

  async function more() {
    if (!next) return;
    const page = await api.get<Page<Task>>(`/tasks?${qs}&cursor=${next}`);
    setExtra((x) => [...x, ...page.items]);
    setCursor(page.nextCursor);
  }

  return (
    <>
      <PageHead
        title="Tasks"
        action={
          <Link className="button primary" href="/tasks/new">
            New task
          </Link>
        }
      >
        Every unit of work is typed, owned, budgeted and auditable. Engineering tasks run as durable
        workflows: plan, build, review, verify, approve.
      </PageHead>
      <div className="row" style={{ marginBottom: 12 }}>
        {FILTERS.map((x) => (
          <button
            key={x.key}
            className={x.key === filter ? "primary small" : "small"}
            onClick={() => {
              setFilter(x.key);
              setExtra([]);
            }}
          >
            {x.label}
          </button>
        ))}
        <span className="spacer" />
        <select
          value={projectId}
          onChange={(e) => {
            setProjectId(e.target.value);
            setExtra([]);
          }}
          aria-label="Project"
        >
          <option value="">All projects</option>
          {(projects.data ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <ErrorBanner error={tasks.error} />
      <Card>
        <DataTable
          rows={rows}
          rowKey={(t) => t.id}
          empty="No tasks match."
          columns={[
            { key: "t", label: "Task", render: (t) => <Link href={`/tasks/${t.id}`}>{t.title}</Link> },
            { key: "k", label: "Kind", render: (t) => humanise(t.kind) },
            { key: "s", label: "Status", render: (t) => <Badge status={t.status} /> },
            { key: "r", label: "Risk", render: (t) => <Badge status={t.riskLevel} /> },
            { key: "p", label: "Project", render: (t) => name(t.projectId) },
            {
              key: "b",
              label: "Spent / budget",
              num: true,
              render: (t) => `${usd(t.spentUsd)} / ${usd(t.budget.maxUsd, 2)}`,
            },
            { key: "c", label: "Created", render: (t) => when(t.createdAt) },
          ]}
        />
        {next && (
          <div style={{ textAlign: "center", marginTop: 10 }}>
            <button onClick={() => void more()}>Load more</button>
          </div>
        )}
      </Card>
    </>
  );
}
