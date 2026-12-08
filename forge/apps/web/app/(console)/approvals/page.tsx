"use client";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useState } from "react";
import { Badge, Card, DataTable, Diff, ErrorBanner, Field, KV, PageHead, Tabs } from "@/components/ui";
import { api } from "@/lib/api";
import { humanise, short, stamp, when } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import type { Approval, Project } from "@/lib/types";

export default function ApprovalsPage() {
  return (
    <Suspense>
      <Approvals />
    </Suspense>
  );
}

function Approvals() {
  const params = useSearchParams();
  const [tab, setTab] = useState<"pending" | "decided">("pending");
  const [selected, setSelected] = useState<string | null>(params.get("id"));
  const list = useApi<Approval[]>(
    `/approvals?status=${tab === "pending" ? "pending" : "granted,rejected,expired,cancelled"}`,
    { live: (e) => e.eventType.startsWith("approval.") },
  );
  const projects = useApi<Project[]>("/projects");
  const projectName = (id: string) => projects.data?.find((p) => p.id === id)?.name ?? short(id);
  const current =
    list.data?.find((a) => a.id === selected) ?? (tab === "pending" ? list.data?.[0] : undefined);

  return (
    <>
      <PageHead title="Approvals">
        Plans, pull requests and other consequential actions wait here for a person. The requester can never
        approve their own request; critical risk needs an admin.
      </PageHead>
      <Tabs
        value={tab}
        onChange={(t) => {
          setTab(t);
          setSelected(null);
        }}
        tabs={[
          {
            key: "pending",
            label: `Pending${list.data && tab === "pending" ? ` (${list.data.length})` : ""}`,
          },
          { key: "decided", label: "Decided" },
        ]}
      />
      <ErrorBanner error={list.error} />
      <div className="grid cols-3">
        <Card className={current ? "" : "span-2"}>
          <DataTable
            rows={list.data ?? []}
            rowKey={(a) => a.id}
            empty={tab === "pending" ? "Nothing is waiting for a decision." : "No decisions yet."}
            columns={[
              {
                key: "s",
                label: "Request",
                render: (a) => (
                  <>
                    <button
                      className="small"
                      style={{
                        border: "none",
                        padding: 0,
                        background: "none",
                        color: "var(--accent)",
                        textAlign: "left",
                        fontWeight: a.id === current?.id ? 600 : 400,
                      }}
                      onClick={() => setSelected(a.id)}
                    >
                      {a.summary}
                    </button>
                    {current && <div className="faint">{projectName(a.projectId)}</div>}
                  </>
                ),
              },
              { key: "r", label: "Risk", render: (a) => <Badge status={a.risk} /> },
              // With a request open the list narrows to what is needed to pick the next one.
              ...(current
                ? []
                : [
                    { key: "st", label: "Status", render: (a: Approval) => <Badge status={a.status} /> },
                    { key: "p", label: "Project", render: (a: Approval) => projectName(a.projectId) },
                  ]),
              {
                key: "t",
                label: tab === "pending" ? "Waiting" : "Decided",
                render: (a) => when(tab === "pending" ? a.createdAt : a.decidedAt),
              },
            ]}
          />
        </Card>
        {current && (
          <div className="span-2">
            <ApprovalDetail
              key={current.id}
              approval={current}
              projectName={projectName(current.projectId)}
              onDecided={list.reload}
            />
          </div>
        )}
      </div>
    </>
  );
}

function ApprovalDetail({
  approval: a,
  projectName,
  onDecided,
}: {
  approval: Approval;
  projectName: string;
  onDecided: () => void;
}) {
  const [reason, setReason] = useState("");
  const decide = useAction(async (decision: "granted" | "rejected") => {
    await api.post(`/approvals/${a.id}/decision`, { decision, reason });
    onDecided();
  });
  const evidence = a.detail.evidence ?? [];
  return (
    <Card
      title={a.summary}
      hint={
        <>
          <span className="mono">{a.action}</span> · {projectName} · requested by{" "}
          {a.requestedBy.name ?? a.requestedBy.type} {when(a.createdAt)}
        </>
      }
      action={<Badge status={a.status} />}
    >
      <div className="stack">
        <KV
          items={[
            ["Risk", <Badge key="r" status={a.risk} />],
            ["Target", a.targetEnvironment],
            ["Task", a.taskId ? <Link href={`/tasks/${a.taskId}`}>{short(a.taskId)}</Link> : null],
            ["Expires", a.expiresAt ? stamp(a.expiresAt) : "never"],
            ...(a.decidedAt
              ? ([["Decision", `${humanise(a.status)} ${stamp(a.decidedAt)}: ${a.reason ?? ""}`]] as [
                  string,
                  string,
                ][])
              : []),
          ]}
        />
        {a.detail.plan && (
          <div>
            <h3 style={{ marginBottom: 6 }}>Plan</h3>
            <pre>{a.detail.plan}</pre>
          </div>
        )}
        {a.detail.diff && (
          <div>
            <h3 style={{ marginBottom: 6 }}>Change</h3>
            <Diff text={a.detail.diff} />
          </div>
        )}
        {evidence.length > 0 && (
          <div>
            <h3 style={{ marginBottom: 6 }}>Evidence</h3>
            <ul className="list-plain">
              {evidence.map((e, i) => (
                <li key={i}>
                  <Badge tone="info" label={e.kind} /> <span className="mono">{e.ref}</span>{" "}
                  {e.detail && <span className="muted">{e.detail}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
        {a.detail.rollback && (
          <div>
            <h3 style={{ marginBottom: 6 }}>Rollback</h3>
            <p className="muted" style={{ margin: 0 }}>
              {a.detail.rollback}
            </p>
          </div>
        )}
        {a.status === "pending" &&
          (a.canDecide ? (
            <div className="form" style={{ borderTop: "1px solid var(--border)", paddingTop: 12 }}>
              <ErrorBanner error={decide.error} />
              <Field label="Reason (recorded in the audit trail)">
                <textarea
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="What you checked and why you decided this way"
                />
              </Field>
              <div className="row">
                <button
                  className="primary"
                  disabled={decide.busy || reason.trim().length < 3}
                  onClick={() => void decide.run("granted")}
                >
                  Approve
                </button>
                <button
                  className="danger"
                  disabled={decide.busy || reason.trim().length < 3}
                  onClick={() => void decide.run("rejected")}
                >
                  Reject
                </button>
              </div>
            </div>
          ) : (
            <div className="banner info">
              You cannot decide this request: it needs a different person or a more senior role.
            </div>
          ))}
      </div>
    </Card>
  );
}
