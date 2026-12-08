"use client";
import { roleAtLeast, useMe } from "@/components/shell";
import { Badge, Card, ErrorBanner, KV, PageHead } from "@/components/ui";
import { api } from "@/lib/api";
import { humanise, usd, when } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";

interface Proposal {
  id: string;
  title: string;
  area: string;
  hypothesis: string;
  evidence: unknown[];
  expectedSavingsUsd: number | null;
  regressionImpact: string;
  status: string;
  candidateBranch: string | null;
  createdBy: { type: string; id: string };
  decidedBy: string | null;
  decidedAt: string | null;
  createdAt: string;
}

export default function ImprovementsPage() {
  const me = useMe();
  const list = useApi<Proposal[]>("/improvements");
  const decide = useAction(async (id: string, decision: string) => {
    await api.post(`/improvements/${id}/decision`, { decision });
    list.reload();
  });
  return (
    <>
      <PageHead title="Improvements to FORGE">
        FORGE proposes changes to itself: routing, prompts, caching, tools. Proposals are evaluated against a
        baseline and decided by an admin. Accepting a proposal records the decision; it never applies a change
        on its own, and FORGE cannot change its own permissions, audit or approval rules.
      </PageHead>
      <ErrorBanner error={list.error ?? decide.error} />
      <div className="stack">
        {(list.data ?? []).length === 0 && (
          <Card>
            <div className="empty">
              No proposals yet. The cost analyst&apos;s recommendations can be proposed from the Intelligence
              page.
            </div>
          </Card>
        )}
        {(list.data ?? []).map((p) => (
          <Card
            key={p.id}
            title={p.title}
            hint={`${humanise(p.area)} · proposed by ${p.createdBy.type} ${when(p.createdAt)}`}
            action={<Badge status={p.status} />}
          >
            <KV
              items={[
                ["Hypothesis", p.hypothesis],
                [
                  "Expected savings",
                  p.expectedSavingsUsd != null ? `${usd(p.expectedSavingsUsd)} per month` : "not estimated",
                ],
                ["Regression risk", p.regressionImpact || "not assessed"],
                ["Candidate branch", p.candidateBranch ?? "none"],
                ...(p.decidedAt
                  ? ([["Decided", `${humanise(p.status)} ${when(p.decidedAt)}`]] as [string, string][])
                  : []),
              ]}
            />
            {p.evidence.length > 0 && (
              <pre style={{ marginTop: 10 }}>{JSON.stringify(p.evidence, null, 2)}</pre>
            )}
            {roleAtLeast(me.user.role, "admin") && ["proposed", "needs_evaluation"].includes(p.status) && (
              <div className="row" style={{ marginTop: 10 }}>
                <button
                  className="primary"
                  disabled={decide.busy}
                  onClick={() => void decide.run(p.id, "accepted")}
                >
                  Accept
                </button>
                <button disabled={decide.busy} onClick={() => void decide.run(p.id, "needs_evaluation")}>
                  Needs evaluation
                </button>
                <button
                  className="danger"
                  disabled={decide.busy}
                  onClick={() => void decide.run(p.id, "rejected")}
                >
                  Reject
                </button>
              </div>
            )}
          </Card>
        ))}
      </div>
    </>
  );
}
