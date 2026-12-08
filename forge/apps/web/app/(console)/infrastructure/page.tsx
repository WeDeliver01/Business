"use client";
import { roleAtLeast, useMe } from "@/components/shell";
import { Badge, Card, DataTable, ErrorBanner, Gate, KV, PageHead, Stat } from "@/components/ui";
import { api } from "@/lib/api";
import { humanise, when } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";

interface Infra {
  services: Record<string, { ok: boolean; detail: string }>;
  providerMode: string;
  sandboxMode: string;
  providers: { provider: string; healthy: boolean; circuit: string }[];
  workers: {
    workerId: string;
    kind: string;
    hostname: string;
    info: Record<string, unknown>;
    startedAt: string;
    lastSeenAt: string;
    healthy: boolean;
  }[];
  activeSandboxes: number;
  alerts: { id: string; kind: string; severity: string; message: string; createdAt: string }[];
}

export default function InfrastructurePage() {
  const me = useMe();
  const infra = useApi<Infra>("/infrastructure", { intervalMs: 15_000 });
  const resolve = useAction(async (id: string) => {
    await api.post(`/alerts/${id}/resolve`);
    infra.reload();
  });
  return (
    <>
      <PageHead title="Infrastructure">
        The control plane, its dependencies, the workers running agents, and the sandboxes they work in.
        Refreshes every 15 seconds.
      </PageHead>
      <Gate {...infra} what="Checking services">
        {(d) => (
          <div className="stack">
            <div className="grid cols-4">
              {Object.entries(d.services).map(([k, v]) => (
                <Stat
                  key={k}
                  label={humanise(k)}
                  value={<Badge status={v.ok ? "healthy" : "failed"} label={v.ok ? "Healthy" : "Down"} />}
                  sub={v.detail}
                />
              ))}
              <Stat label="Active sandboxes" value={d.activeSandboxes} sub={`Mode: ${d.sandboxMode}`} />
            </div>
            {d.sandboxMode.includes("unisolated") && (
              <div className="banner">
                Sandboxes run without container isolation. This mode is for development only.
              </div>
            )}
            <Card
              title="Workers"
              hint="Workers report a heartbeat every 30 seconds; one silent for 2 minutes is marked unhealthy."
            >
              <DataTable
                rows={d.workers}
                rowKey={(w) => w.workerId}
                empty="No workers have reported. Start the worker process."
                columns={[
                  { key: "id", label: "Worker", render: (w) => <span className="mono">{w.workerId}</span> },
                  { key: "k", label: "Kind", render: (w) => w.kind },
                  {
                    key: "h",
                    label: "Health",
                    render: (w) => (
                      <Badge
                        status={w.healthy ? "healthy" : "failed"}
                        label={w.healthy ? "Healthy" : "Silent"}
                      />
                    ),
                  },
                  {
                    key: "i",
                    label: "Mode",
                    render: (w) => (
                      <span className="small">
                        {Object.entries(w.info)
                          .map(([k, v]) => `${k}: ${String(v)}`)
                          .join(" · ")}
                      </span>
                    ),
                  },
                  { key: "s", label: "Started", render: (w) => when(w.startedAt) },
                  { key: "l", label: "Last seen", render: (w) => when(w.lastSeenAt) },
                ]}
              />
            </Card>
            <div className="grid cols-2">
              <Card title="Model providers">
                <KV
                  items={d.providers.map((p) => [
                    p.provider,
                    <Badge
                      key={p.provider}
                      status={p.healthy ? "healthy" : "failed"}
                      label={`${p.healthy ? "Healthy" : "Unhealthy"} · circuit ${humanise(p.circuit)}`}
                    />,
                  ])}
                />
                <p className="faint" style={{ marginBottom: 0 }}>
                  Provider mode:{" "}
                  {d.providerMode === "scripted" ? "scripted demo provider (no API keys configured)" : "live"}
                </p>
              </Card>
              <Card title="Open alerts">
                <DataTable
                  rows={d.alerts}
                  rowKey={(a) => a.id}
                  empty="No open alerts."
                  columns={[
                    {
                      key: "s",
                      label: "Severity",
                      render: (a) => (
                        <Badge
                          status={a.severity === "critical" ? "critical" : "pending"}
                          label={humanise(a.severity)}
                        />
                      ),
                    },
                    { key: "k", label: "Kind", render: (a) => humanise(a.kind) },
                    { key: "m", label: "Message", render: (a) => a.message },
                    { key: "w", label: "Raised", render: (a) => when(a.createdAt) },
                    {
                      key: "x",
                      label: "",
                      render: (a) =>
                        roleAtLeast(me.user.role, "engineer") ? (
                          <button
                            className="small"
                            disabled={resolve.busy}
                            onClick={() => void resolve.run(a.id)}
                          >
                            Resolve
                          </button>
                        ) : null,
                    },
                  ]}
                />
              </Card>
            </div>
            <ErrorBanner error={resolve.error} />
          </div>
        )}
      </Gate>
    </>
  );
}
