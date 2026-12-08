"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, type ReactNode } from "react";
import { api } from "@/lib/api";
import { useApi, type Me } from "@/lib/hooks";
import { useLive } from "@/lib/live";
import { Badge, Loading } from "./ui";

const NAV: { group: string; items: { href: string; label: string; minRole?: string }[] }[] = [
  {
    group: "Command",
    items: [
      { href: "/", label: "Command Centre" },
      { href: "/approvals", label: "Approvals" },
      { href: "/tasks", label: "Tasks" },
      { href: "/projects", label: "Projects" },
    ],
  },
  {
    group: "Workforce",
    items: [
      { href: "/workforce", label: "Agents" },
      { href: "/memory", label: "Memory" },
    ],
  },
  {
    group: "Labs",
    items: [
      { href: "/labs/research", label: "Research" },
      { href: "/labs/testing", label: "Testing" },
      { href: "/labs/experiments", label: "Experiments" },
      { href: "/labs/simulation", label: "Simulation" },
    ],
  },
  {
    group: "Intelligence",
    items: [
      { href: "/intelligence", label: "Cost and routing" },
      { href: "/improvements", label: "Improvements" },
    ],
  },
  {
    group: "Operations",
    items: [
      { href: "/infrastructure", label: "Infrastructure" },
      { href: "/audit", label: "Audit" },
      { href: "/settings", label: "Settings" },
    ],
  },
];

const MeContext = createContext<Me | null>(null);
export function useMe(): Me {
  const me = useContext(MeContext);
  if (!me) throw new Error("useMe outside the console shell");
  return me;
}

const ROLE_ORDER = ["viewer", "reviewer", "engineer", "admin", "owner"];
export function roleAtLeast(role: string, min: string): boolean {
  return ROLE_ORDER.indexOf(role) >= ROLE_ORDER.indexOf(min);
}

export function Shell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const me = useApi<Me>("/auth/me");
  const pending = useApi<{ id: string }[]>("/approvals?status=pending", {
    live: (e) => e.eventType.startsWith("approval."),
  });
  const { connected } = useLive();

  if (!me.data)
    return (
      <div style={{ padding: 40 }}>
        {me.error ? <div className="banner error">{me.error}</div> : <Loading what="Signing in" />}
      </div>
    );
  const user = me.data.user;

  async function signOut() {
    await api.post("/auth/sign-out").catch(() => undefined);
    router.push("/sign-in");
  }

  return (
    <MeContext.Provider value={me.data}>
      <div className="app">
        <aside className="sidebar">
          <div className="brand">
            FORGE
            <small>Autonomous engineering OS</small>
          </div>
          <nav className="nav">
            {NAV.map((g) => (
              <div key={g.group}>
                <div className="nav-group">{g.group}</div>
                {g.items.map((it) => {
                  const active = it.href === "/" ? pathname === "/" : pathname.startsWith(it.href);
                  const count = it.href === "/approvals" ? (pending.data?.length ?? 0) : 0;
                  return (
                    <Link key={it.href} href={it.href} className={active ? "active" : ""}>
                      {it.label}
                      {count > 0 && <span className="count">{count}</span>}
                    </Link>
                  );
                })}
              </div>
            ))}
          </nav>
        </aside>
        <div className="main">
          <header className="topbar">
            <div className="row">
              {me.data.providerMode === "scripted" ? (
                <Badge tone="warning" label="Scripted provider: demo output, not model reasoning" />
              ) : (
                <Badge tone="good" label="Live model providers" />
              )}
              <span className="faint">Sandboxes: {me.data.sandboxMode}</span>
            </div>
            <div className="who">
              <span title={connected ? "Live event stream connected" : "Live event stream reconnecting"}>
                <span className={`live-dot ${connected ? "on" : ""}`} />
                {connected ? "Live" : "Reconnecting"}
              </span>
              <span>
                {user.name} <span className="faint">({user.role})</span>
              </span>
              <button className="small" onClick={() => void signOut()}>
                Sign out
              </button>
            </div>
          </header>
          <main className="content">{children}</main>
        </div>
      </div>
    </MeContext.Provider>
  );
}
