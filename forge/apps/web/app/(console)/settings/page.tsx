"use client";
import { useState, type FormEvent } from "react";
import { roleAtLeast, useMe } from "@/components/shell";
import { Badge, Card, DataTable, ErrorBanner, Field, PageHead } from "@/components/ui";
import { api } from "@/lib/api";
import { when } from "@/lib/format";
import { useAction, useApi } from "@/lib/hooks";
import type { Project } from "@/lib/types";

interface Member {
  id: string;
  email: string;
  name: string;
  role: string;
  createdAt: string;
  disabledAt: string | null;
}
interface Session {
  id: string;
  userAgent: string;
  ip: string;
  createdAt: string;
  expiresAt: string;
  current: boolean;
}

const ROLES = ["viewer", "reviewer", "engineer", "admin", "owner"];

export default function SettingsPage() {
  const me = useMe();
  const isAdmin = roleAtLeast(me.user.role, "admin");
  return (
    <>
      <PageHead title="Settings">
        Your sessions{isAdmin ? ", and the people in this workspace" : ""}.
      </PageHead>
      <div className="stack">
        {isAdmin && <Members />}
        <Sessions />
      </div>
    </>
  );
}

function Members() {
  const me = useMe();
  const members = useApi<Member[]>("/members");
  const projects = useApi<Project[]>("/projects");
  const [f, setF] = useState({
    name: "",
    email: "",
    role: "engineer",
    password: "",
    projectIds: [] as string[],
  });
  const invite = useAction(async () => {
    await api.post("/members", f);
    setF({ name: "", email: "", role: "engineer", password: "", projectIds: [] });
    members.reload();
  });
  const update = useAction(async (id: string, body: { role?: string; disabled?: boolean }) => {
    await api.patch(`/members/${id}`, body);
    members.reload();
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    void invite.run();
  }
  return (
    <div className="grid cols-3">
      <Card
        title="Members"
        className="span-2"
        hint="Viewers and reviewers see only projects they are added to. Critical-risk approvals need an admin."
      >
        <ErrorBanner error={members.error ?? update.error} />
        <DataTable
          rows={members.data ?? []}
          rowKey={(m) => m.id}
          columns={[
            {
              key: "n",
              label: "Person",
              render: (m) => (
                <>
                  {m.name}
                  <div className="faint">{m.email}</div>
                </>
              ),
            },
            {
              key: "r",
              label: "Role",
              render: (m) =>
                m.id === me.user.id ? (
                  m.role
                ) : (
                  <select
                    value={m.role}
                    onChange={(e) => void update.run(m.id, { role: e.target.value })}
                    aria-label={`Role for ${m.name}`}
                  >
                    {ROLES.filter((r) => r !== "owner" || me.user.role === "owner").map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                ),
            },
            {
              key: "s",
              label: "Status",
              render: (m) =>
                m.disabledAt ? <Badge status="cancelled" label="Disabled" /> : <Badge status="active" />,
            },
            { key: "c", label: "Joined", render: (m) => when(m.createdAt) },
            {
              key: "x",
              label: "",
              render: (m) =>
                m.id !== me.user.id ? (
                  <button
                    className="small"
                    onClick={() => void update.run(m.id, { disabled: !m.disabledAt })}
                  >
                    {m.disabledAt ? "Enable" : "Disable"}
                  </button>
                ) : null,
            },
          ]}
        />
      </Card>
      <Card title="Add a person">
        <form className="form" onSubmit={submit}>
          <ErrorBanner error={invite.error} />
          <Field label="Name">
            <input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required />
          </Field>
          <Field label="Email">
            <input
              type="email"
              value={f.email}
              onChange={(e) => setF({ ...f, email: e.target.value })}
              required
            />
          </Field>
          <Field label="Role">
            <select value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })}>
              {ROLES.filter((r) => r !== "owner" || me.user.role === "owner").map((r) => (
                <option key={r}>{r}</option>
              ))}
            </select>
          </Field>
          <Field label="Initial password" hint="At least 12 characters. Share it out of band.">
            <input
              type="password"
              value={f.password}
              onChange={(e) => setF({ ...f, password: e.target.value })}
              minLength={12}
              required
              autoComplete="new-password"
            />
          </Field>
          <Field label="Projects">
            <select
              multiple
              value={f.projectIds}
              onChange={(e) => setF({ ...f, projectIds: [...e.target.selectedOptions].map((o) => o.value) })}
              style={{ minHeight: 70 }}
            >
              {(projects.data ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <button className="primary" disabled={invite.busy}>
            Add
          </button>
        </form>
      </Card>
    </div>
  );
}

function Sessions() {
  const sessions = useApi<Session[]>("/auth/sessions");
  const revoke = useAction(async (id: string) => {
    await api.del(`/auth/sessions/${id}`);
    sessions.reload();
  });
  return (
    <Card title="Your sessions" hint="Revoke any you do not recognise.">
      <ErrorBanner error={sessions.error ?? revoke.error} />
      <DataTable
        rows={sessions.data ?? []}
        rowKey={(s) => s.id}
        columns={[
          {
            key: "u",
            label: "Client",
            render: (s) => <span className="small">{s.userAgent.slice(0, 90) || "unknown"}</span>,
          },
          { key: "i", label: "IP", render: (s) => <span className="mono">{s.ip}</span> },
          { key: "c", label: "Signed in", render: (s) => when(s.createdAt) },
          { key: "e", label: "Expires", render: (s) => new Date(s.expiresAt).toLocaleString() },
          {
            key: "x",
            label: "",
            render: (s) =>
              s.current ? (
                <Badge tone="info" label="This session" />
              ) : (
                <button className="small danger" onClick={() => void revoke.run(s.id)}>
                  Revoke
                </button>
              ),
          },
        ]}
      />
    </Card>
  );
}
