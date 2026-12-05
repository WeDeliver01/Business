"use client";
import { useState } from "react";
import { cn } from "@/lib/utils";

/** Chart roles, read from the design tokens so charts and UI never drift apart. */
export const C = {
  s1: "var(--color-series-1)",
  s2: "var(--color-series-2)",
  s3: "var(--color-series-3)",
  grid: "var(--color-grid)",
  axis: "var(--color-axis)",
  ink2: "var(--color-muted-foreground)",
  critical: "var(--color-critical-mark)",
  surface: "var(--color-card)",
} as const;

export const axisProps = {
  stroke: C.axis,
  tick: { fill: C.ink2, fontSize: 12 },
  tickLine: false,
  axisLine: { stroke: C.axis },
} as const;

type Row = { name: string; color: string; value: string; key: "line" | "bar" };

/** Tooltip body: value first and strong, series name secondary, a short line key per series. */
export function TooltipCard({ title, rows }: { title: string; rows: Row[] }) {
  return (
    <div className="min-w-44 rounded-lg border bg-card px-3 py-2.5 text-sm shadow-ambient-hover">
      <p className="mb-1.5 text-xs font-medium text-muted-foreground">{title}</p>
      <ul className="grid gap-1">
        {rows.map((r) => (
          <li key={r.name} className="flex items-center gap-2">
            <span className={cn("shrink-0 rounded-full", r.key === "line" ? "h-0.5 w-3" : "h-2.5 w-2.5 rounded-sm")} style={{ background: r.color }} aria-hidden />
            <span className="tabular font-semibold">{r.value}</span>
            <span className="text-muted-foreground">{r.name}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Legend({ items }: { items: { name: string; color: string; shape?: "line" | "bar" }[] }) {
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {items.map((i) => (
        <li key={i.name} className="flex items-center gap-1.5">
          <span className={i.shape === "line" ? "h-0.5 w-3 rounded-full" : "size-2.5 rounded-sm"} style={{ background: i.color }} aria-hidden />
          {i.name}
        </li>
      ))}
    </ul>
  );
}

/** Every chart carries its numbers as a table too: hover never gates a value. */
export function ChartFrame({ children, table, legend, className }: {
  children: React.ReactNode; table: React.ReactNode; legend?: React.ReactNode; className?: string;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <div className={className}>
      <div className="mb-3 flex items-center justify-between gap-4">
        <div>{legend}</div>
        <button type="button" onClick={() => setAsTable((v) => !v)} className="text-xs font-semibold text-muted-foreground underline-offset-4 hover:text-foreground hover:underline">
          {asTable ? "Show chart" : "Show table"}
        </button>
      </div>
      {asTable ? <div className="max-h-80 overflow-y-auto">{table}</div> : children}
    </div>
  );
}
