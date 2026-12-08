"use client";
import Link from "next/link";
import { Badge, Card, DataTable, ErrorBanner, PageHead } from "@/components/ui";
import { humanise, num, pct, usd } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import type { Agent } from "@/lib/types";

const LEVELS: Record<string, string> = {
  observe: "Observe: read and analyse only",
  experiment: "Experiment: change code in an isolated sandbox",
  propose: "Propose: open pull requests and requests for approval",
  execute: "Execute: act on infrastructure after approval",
};

export default function WorkforcePage() {
  const agents = useApi<Agent[]>("/agents", { live: (e) => e.eventType.startsWith("agent.") });
  const depts = [...new Set((agents.data ?? []).map((a) => a.department))].sort();
  return (
    <>
      <PageHead title="Workforce">
        Specialised agents with versioned instructions, explicit tool grants, a permission level, a model
        policy and budgets. Edits create a new version; widening permissions needs an admin.
      </PageHead>
      <ErrorBanner error={agents.error} />
      <div className="stack">
        {depts.map((d) => (
          <Card key={d} title={humanise(d)}>
            <DataTable
              rows={(agents.data ?? []).filter((a) => a.department === d)}
              rowKey={(a) => a.slug}
              columns={[
                {
                  key: "n",
                  label: "Agent",
                  render: (a) => (
                    <>
                      <Link href={`/workforce/${a.slug}`}>{a.name}</Link>{" "}
                      <span className="faint">v{a.version}</span>
                      <div className="faint">{a.description}</div>
                    </>
                  ),
                },
                {
                  key: "st",
                  label: "State",
                  render: (a) => (
                    <Badge
                      status={a.status !== "active" ? a.status : a.state === "working" ? "running" : "active"}
                      label={
                        a.status !== "active"
                          ? humanise(a.status)
                          : a.state === "working"
                            ? `Working (${a.stats?.running ?? 0})`
                            : "Available"
                      }
                    />
                  ),
                },
                {
                  key: "p",
                  label: "Permission",
                  render: (a) => <span title={LEVELS[a.permissionLevel]}>{humanise(a.permissionLevel)}</span>,
                },
                { key: "m", label: "Workload class", render: (a) => humanise(a.modelPolicy.workloadClass) },
                { key: "r", label: "Runs (30d)", num: true, render: (a) => num(a.stats?.runs) },
                {
                  key: "s",
                  label: "Success",
                  num: true,
                  render: (a) => (a.stats?.successRate != null ? pct(a.stats.successRate) : "n/a"),
                },
                { key: "c", label: "Cost (30d)", num: true, render: (a) => usd(a.stats?.costUsd ?? 0) },
                {
                  key: "conf",
                  label: "Avg confidence",
                  num: true,
                  render: (a) => (a.stats?.avgConfidence != null ? pct(a.stats.avgConfidence) : "n/a"),
                },
              ]}
            />
          </Card>
        ))}
      </div>
    </>
  );
}
