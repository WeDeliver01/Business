"use client";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useState, type FormEvent } from "react";
import { Card, ErrorBanner, Field, PageHead } from "@/components/ui";
import { api } from "@/lib/api";
import { useAction, useApi } from "@/lib/hooks";
import type { Agent, Project } from "@/lib/types";

const KINDS: { value: string; label: string; help: string }[] = [
  {
    value: "engineering",
    label: "Engineering",
    help: "Full workflow: the Project Director plans, specialists build, an independent reviewer checks, QA verifies, a person approves the pull request.",
  },
  {
    value: "investigation",
    label: "Investigation",
    help: "The Software Architect inspects the repository and reports findings. No changes.",
  },
  { value: "review", label: "Review", help: "The Code Reviewer reviews the current branch." },
  { value: "verification", label: "Verification", help: "The QA Engineer runs and extends tests." },
  { value: "documentation", label: "Documentation", help: "The Documentation Writer updates docs." },
  { value: "experiment", label: "Experiment", help: "The Performance Engineer runs a measured experiment." },
  {
    value: "research",
    label: "Research",
    help: "The Research Analyst gathers sources and reports. No repository access.",
  },
];

export default function NewTaskPage() {
  return (
    <Suspense>
      <NewTask />
    </Suspense>
  );
}

function NewTask() {
  const router = useRouter();
  const params = useSearchParams();
  const projects = useApi<Project[]>("/projects");
  const agents = useApi<Agent[]>("/agents");
  const [projectId, setProjectId] = useState(params.get("projectId") ?? "");
  const [title, setTitle] = useState("");
  const [objective, setObjective] = useState("");
  const [criteria, setCriteria] = useState("");
  const [kind, setKind] = useState("engineering");
  const [risk, setRisk] = useState("moderate");
  const [priority, setPriority] = useState(3);
  const [maxUsd, setMaxUsd] = useState(5);
  const [planApproval, setPlanApproval] = useState(false);
  const [agent, setAgent] = useState("");
  const [idemKey] = useState(() => crypto.randomUUID());
  const pid = projectId || projects.data?.[0]?.id || "";

  const submit = useAction(async () => {
    const res = await api.post<{ taskId: string }>(
      `/projects/${pid}/tasks`,
      {
        title,
        objective,
        kind,
        riskLevel: risk,
        priority,
        acceptanceCriteria: criteria
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean),
        budget: { maxUsd, maxInputTokens: 2_000_000, maxOutputTokens: 200_000 },
        requirePlanApproval: planApproval,
        ...(agent ? { assignedAgentSlug: agent } : {}),
      },
      { "Idempotency-Key": idemKey },
    );
    router.push(`/tasks/${res.taskId}`);
  });

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void submit.run();
  }

  const help = KINDS.find((k) => k.value === kind)?.help;
  return (
    <>
      <PageHead title="New task">
        Describe the outcome, not the steps. Acceptance criteria are what the reviewer and QA check against.
      </PageHead>
      <Card>
        <form className="form" onSubmit={onSubmit} style={{ maxWidth: 820 }}>
          <ErrorBanner error={submit.error} />
          <div className="two">
            <Field label="Project">
              <select value={pid} onChange={(e) => setProjectId(e.target.value)} required>
                {(projects.data ?? []).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Kind" hint={help}>
              <select value={kind} onChange={(e) => setKind(e.target.value)}>
                {KINDS.map((k) => (
                  <option key={k.value} value={k.value}>
                    {k.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <Field label="Title">
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              minLength={3}
              maxLength={200}
              required
              placeholder="Speed up the financial summary"
            />
          </Field>
          <Field label="Objective">
            <textarea
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              minLength={10}
              required
              placeholder="What should be true when this is done, and why it matters"
            />
          </Field>
          <Field label="Acceptance criteria" hint="One per line">
            <textarea
              value={criteria}
              onChange={(e) => setCriteria(e.target.value)}
              required
              placeholder={"Existing tests pass\nsummarise() is linear in accounts plus entries"}
            />
          </Field>
          <div className="three">
            <Field label="Risk" hint="High and critical work needs plan approval before anything runs">
              <select value={risk} onChange={(e) => setRisk(e.target.value)}>
                <option value="low">Low</option>
                <option value="moderate">Moderate</option>
                <option value="high">High</option>
                <option value="critical">Critical</option>
              </select>
            </Field>
            <Field label="Priority (1 is highest)">
              <input
                type="number"
                min={1}
                max={5}
                value={priority}
                onChange={(e) => setPriority(Number(e.target.value))}
              />
            </Field>
            <Field label="Budget (USD)" hint="Hard stop: agents block when it is reached">
              <input
                type="number"
                min={0.01}
                step={0.5}
                value={maxUsd}
                onChange={(e) => setMaxUsd(Number(e.target.value))}
              />
            </Field>
          </div>
          <div className="two">
            <Field label="Assign a specific agent (optional)">
              <select value={agent} onChange={(e) => setAgent(e.target.value)}>
                <option value="">Default for this kind</option>
                {(agents.data ?? [])
                  .filter((a) => a.status === "active")
                  .map((a) => (
                    <option key={a.slug} value={a.slug}>
                      {a.name}
                    </option>
                  ))}
              </select>
            </Field>
            <label
              className="field"
              style={{ flexDirection: "row", alignItems: "center", gap: 8, marginTop: 18 }}
            >
              <input
                type="checkbox"
                checked={planApproval}
                onChange={(e) => setPlanApproval(e.target.checked)}
              />
              Require plan approval even at lower risk
            </label>
          </div>
          <div className="row">
            <button className="primary" type="submit" disabled={submit.busy || !pid}>
              {submit.busy ? "Starting..." : "Start task"}
            </button>
            <span className="faint">Retrying this form never starts a second workflow.</span>
          </div>
        </form>
      </Card>
    </>
  );
}
