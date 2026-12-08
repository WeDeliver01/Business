"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { useApi, type Me } from "@/lib/hooks";
import { useLive } from "@/lib/live";
import { ALL_APPS, appFor, SECTIONS, sectionFor } from "@/lib/nav";
import { AppIcon, ForgeMark, Icon } from "./icons";
import { Loading } from "./ui";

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
  const [launcher, setLauncher] = useState(false);
  const [account, setAccount] = useState(false);

  // Close menus on navigation.
  useEffect(() => {
    setLauncher(false);
    setAccount(false);
  }, [pathname]);

  if (!me.data)
    return (
      <div className="boot">
        {me.error ? <div className="banner error">{me.error}</div> : <Loading what="Signing in" />}
      </div>
    );
  const user = me.data.user;
  const section = sectionFor(pathname);
  const app = appFor(pathname);
  const pendingCount = pending.data?.length ?? 0;
  const initials = user.name
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();

  async function signOut() {
    await api.post("/auth/sign-out").catch(() => undefined);
    router.push("/sign-in");
  }

  return (
    <MeContext.Provider value={me.data}>
      <header className="gnav">
        <div className="gnav-inner">
          <button
            className="gnav-icon"
            aria-label="All apps"
            aria-expanded={launcher}
            onClick={() => setLauncher((v) => !v)}
          >
            <Icon name="grid" size={18} />
          </button>
          <Link href="/" className="gnav-brand" aria-label="FORGE overview">
            <ForgeMark size={20} color="#1d1d1f" />
            <span>FORGE</span>
          </Link>
          <nav className="gnav-links" aria-label="Sections">
            {SECTIONS.map((s) => (
              <Link key={s.key} href={s.href} className={section?.key === s.key ? "active" : ""}>
                {s.label}
                {s.key === "approvals" && pendingCount > 0 && (
                  <span className="gnav-count">{pendingCount}</span>
                )}
              </Link>
            ))}
          </nav>
          <div className="gnav-right">
            <span
              className="gnav-live"
              title={connected ? "Live updates connected" : "Live updates reconnecting"}
            >
              <span className={`live-dot ${connected ? "on" : ""}`} />
              {connected ? "Live" : "Reconnecting"}
            </span>
            <button
              className="avatar"
              aria-label="Account"
              aria-expanded={account}
              onClick={() => setAccount((v) => !v)}
            >
              {initials}
            </button>
          </div>
        </div>
      </header>
      {me.data.providerMode === "scripted" && (
        <div className="ribbon">
          Demo mode. FORGE is running on its scripted provider: output is illustrative, not model reasoning.{" "}
          <Link href="/intelligence">Cost and routing</Link>
        </div>
      )}

      {section && section.apps.length > 1 && (
        <div className="lnav">
          <div className="lnav-inner">
            <span className="lnav-title">{section.label}</span>
            <nav className="lnav-links">
              {section.apps.map((a) => (
                <Link key={a.href} href={a.href} className={app?.href === a.href ? "active" : ""}>
                  {a.label}
                </Link>
              ))}
            </nav>
          </div>
        </div>
      )}

      {launcher && <Launcher onClose={() => setLauncher(false)} pendingCount={pendingCount} />}
      {account && (
        <Popover onClose={() => setAccount(false)} className="account-menu">
          <div className="account-head">
            <span className="avatar large">{initials}</span>
            <div>
              <div className="account-name">{user.name}</div>
              <div className="faint">{user.email}</div>
            </div>
          </div>
          <dl className="kv account-kv">
            <dt>Role</dt>
            <dd style={{ textTransform: "capitalize" }}>{user.role}</dd>
            <dt>Models</dt>
            <dd>{me.data.providerMode === "scripted" ? "Scripted demo provider" : "Live providers"}</dd>
            <dt>Sandboxes</dt>
            <dd>{me.data.sandboxMode}</dd>
          </dl>
          <div className="account-actions">
            <Link className="button" href="/settings">
              Settings
            </Link>
            <button onClick={() => void signOut()}>Sign out</button>
          </div>
        </Popover>
      )}

      <main className="content">{children}</main>
      <footer className="console-foot">
        <span>FORGE operations console</span>
        <span>State changes and tool calls are recorded in the audit log.</span>
      </footer>
    </MeContext.Provider>
  );
}

function Popover({
  children,
  onClose,
  className,
}: {
  children: ReactNode;
  onClose: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    const onDown = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (ref.current && !ref.current.contains(t) && !t.closest(".gnav-icon, .avatar")) onClose();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("mousedown", onDown);
    };
  }, [onClose]);
  return (
    <div ref={ref} className={`popover ${className ?? ""}`} role="dialog">
      {children}
    </div>
  );
}

/** iCloud-style app grid: every part of the console, one click away. */
function Launcher({ onClose, pendingCount }: { onClose: () => void; pendingCount: number }) {
  return (
    <Popover onClose={onClose} className="launcher">
      <div className="launcher-grid">
        {ALL_APPS.map((a) => (
          <Link key={a.href} href={a.href} className="launcher-app">
            <span className="launcher-icon">
              <AppIcon name={a.icon} color={a.color} size={52} />
              {a.href === "/approvals" && pendingCount > 0 && (
                <span className="app-badge">{pendingCount}</span>
              )}
            </span>
            <span className="launcher-label">{a.label}</span>
          </Link>
        ))}
      </div>
    </Popover>
  );
}
