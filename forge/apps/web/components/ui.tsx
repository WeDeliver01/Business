"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { humanise } from "@/lib/format";

type Tone = "good" | "warning" | "serious" | "critical" | "info" | "neutral";

const GLYPH: Record<Tone, string> = {
  good: "✓",
  warning: "!",
  serious: "▲",
  critical: "✕",
  info: "●",
  neutral: "○",
};

const TONES: Record<string, Tone> = {
  completed: "good",
  passed: "good",
  granted: "good",
  ok: "good",
  healthy: "good",
  verified: "good",
  active: "good",
  accepted: "good",
  allowed: "good",
  concluded: "good",
  approve: "good",
  merged: "good",
  resolved: "good",
  fixed: "good",
  supported: "good",
  pending: "warning",
  waiting_for_human: "warning",
  awaiting_plan_approval: "warning",
  awaiting_pr_approval: "warning",
  awaiting_approval: "warning",
  awaiting_approval_status: "warning",
  review: "warning",
  paused: "warning",
  blocked: "warning",
  hypothesis: "warning",
  needs_evaluation: "warning",
  needs_input: "warning",
  needs_changes: "warning",
  request_changes: "warning",
  half_open: "warning",
  stale: "warning",
  medium: "warning",
  moderate: "warning",
  high: "serious",
  inconclusive: "warning",
  running: "info",
  in_progress: "info",
  waiting_for_tool: "info",
  created: "info",
  queued: "neutral",
  draft: "neutral",
  ready: "info",
  local: "info",
  open: "info",
  planning: "info",
  executing: "info",
  verifying: "info",
  investigating: "info",
  proposed: "info",
  failed: "critical",
  rejected: "critical",
  reject: "critical",
  denied: "critical",
  error: "critical",
  critical: "critical",
  expired: "neutral",
  cancelled: "neutral",
  retired: "neutral",
  superseded: "neutral",
  low: "neutral",
  closed: "good",
  live: "good",
  scripted: "warning",
};

export function toneFor(status: string | null | undefined): Tone {
  return TONES[String(status ?? "")] ?? "neutral";
}

export function Badge({ status, label, tone }: { status?: string | null; label?: ReactNode; tone?: Tone }) {
  const t = tone ?? toneFor(status);
  return (
    <span className={`badge ${t === "neutral" ? "" : t}`}>
      <span className="glyph" aria-hidden>
        {GLYPH[t]}
      </span>
      {label ?? humanise(status)}
    </span>
  );
}

export function Card({
  title,
  hint,
  action,
  children,
  className,
}: {
  title?: ReactNode;
  hint?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`card ${className ?? ""}`}>
      {(title || action || hint) && (
        <div className="card-head">
          <div>
            {title && <h2>{title}</h2>}
            {hint && <div className="hint">{hint}</div>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Stat({
  label,
  value,
  sub,
  href,
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  href?: string;
}) {
  const body = (
    <div className="card stat">
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {sub && <div className="sub">{sub}</div>}
    </div>
  );
  return href ? (
    <Link href={href} style={{ color: "inherit", textDecoration: "none" }}>
      {body}
    </Link>
  ) : (
    body
  );
}

export function PageHead({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="page-head">
      <div>
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {action}
    </div>
  );
}

export function Loading({ what = "Loading" }: { what?: string }) {
  return <div className="empty">{what}...</div>;
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function ErrorBanner({ error }: { error: string | null | undefined }) {
  if (!error) return null;
  return (
    <div className="banner error" role="alert">
      {error}
    </div>
  );
}

export function Gate<T>({
  data,
  error,
  loading,
  children,
  what,
}: {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  children: (d: T) => ReactNode;
  what?: string;
}) {
  if (error && !data) return <ErrorBanner error={error} />;
  if (data === undefined) return loading ? <Loading what={what} /> : null;
  return <>{children(data)}</>;
}

export function Tabs<K extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { key: K; label: ReactNode }[];
  value: K;
  onChange: (k: K) => void;
}) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map((t) => (
        <button
          key={t.key}
          role="tab"
          aria-selected={value === t.key}
          className={value === t.key ? "active" : ""}
          onClick={() => onChange(t.key)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function KV({ items }: { items: [ReactNode, ReactNode][] }) {
  return (
    <dl className="kv">
      {items.map(([k, v], i) => (
        <div key={i} style={{ display: "contents" }}>
          <dt>{k}</dt>
          <dd>{v ?? <span className="faint">none</span>}</dd>
        </div>
      ))}
    </dl>
  );
}

export interface Column<T> {
  key: string;
  label: ReactNode;
  render: (row: T) => ReactNode;
  num?: boolean;
  width?: string;
}

export function DataTable<T>({
  rows,
  columns,
  empty = "Nothing here yet",
  rowKey,
}: {
  rows: T[];
  columns: Column<T>[];
  empty?: ReactNode;
  rowKey: (r: T) => string;
}) {
  if (!rows.length) return <Empty>{empty}</Empty>;
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className={c.num ? "num" : ""} style={c.width ? { width: c.width } : undefined}>
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={rowKey(r)}>
              {columns.map((c) => (
                <td key={c.key} className={c.num ? "num" : ""}>
                  {c.render(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="field">
      {label}
      {children}
      {hint && <span className="faint">{hint}</span>}
    </label>
  );
}

export function Toggle({
  label,
  children,
  initiallyOpen = false,
  buttonClass = "",
}: {
  label: ReactNode;
  children: (close: () => void) => ReactNode;
  initiallyOpen?: boolean;
  buttonClass?: string;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  return open ? (
    <>{children(() => setOpen(false))}</>
  ) : (
    <button className={buttonClass} onClick={() => setOpen(true)}>
      {label}
    </button>
  );
}

export function Meter({ value, max }: { value: number; max: number }) {
  const ratio = max > 0 ? Math.min(value / max, 1) : 0;
  const cls = ratio >= 1 ? "critical" : ratio >= 0.8 ? "warning" : "";
  return (
    <div className={`meter ${cls}`} role="meter" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}>
      <div style={{ width: `${ratio * 100}%` }} />
    </div>
  );
}

export function Diff({ text }: { text: string }) {
  return (
    <pre className="diff">
      {text.split("\n").map((line, i) => {
        const cls =
          line.startsWith("+++") || line.startsWith("---")
            ? ""
            : line.startsWith("+")
              ? "add"
              : line.startsWith("-")
                ? "del"
                : line.startsWith("@@")
                  ? "hunk"
                  : "";
        return (
          <div key={i} className={cls}>
            {line || " "}
          </div>
        );
      })}
    </pre>
  );
}

export function Json({ value }: { value: unknown }) {
  return <pre>{JSON.stringify(value, null, 2)}</pre>;
}
