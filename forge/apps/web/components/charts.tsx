"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";

/**
 * Single-series horizontal bars for breakdowns (spend by model, agent, project). One hue, values
 * labelled in text ink at the end of each bar, a hover tooltip with the full detail.
 */
export function HBars<T>({
  rows,
  value,
  label,
  format,
  detail,
  empty = "No data in this window",
}: {
  rows: T[];
  value: (r: T) => number;
  label: (r: T) => ReactNode;
  format: (n: number) => string;
  detail?: (r: T) => string;
  empty?: string;
}) {
  const max = Math.max(...rows.map(value), 0);
  if (!rows.length || max <= 0) return <div className="empty">{empty}</div>;
  return (
    <div className="bars">
      {rows.map((r, i) => {
        const v = value(r);
        return (
          <div className="bar-row" key={i} title={detail?.(r)}>
            <span className="name">{label(r)}</span>
            <div className="bar-track">
              <div className="bar-fill" style={{ width: `${Math.max((v / max) * 100, 0.5)}%` }} />
            </div>
            <span className="val">{format(v)}</span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Columns over time (one series), anchored to a zero baseline, 2px gaps between columns,
 * 4px rounded data ends, recessive gridlines and a per-column hover tooltip.
 */
export function Columns({
  points,
  format,
  height = 160,
  ariaLabel,
}: {
  points: { x: string; y: number; note?: string }[];
  format: (n: number) => string;
  height?: number;
  ariaLabel: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const [W, setW] = useState(640);
  const box = useRef<HTMLDivElement>(null);
  // Draw at the container's real width so axis text stays 11px instead of scaling with the SVG.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => e && setW(Math.max(240, Math.round(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, [points.length > 0]);
  if (!points.length) return <div className="empty">No data in this window</div>;
  const H = height;
  const padL = 52;
  const padB = 22;
  const padT = 8;
  const max = Math.max(...points.map((p) => p.y), 0) || 1;
  const nice = niceMax(max);
  const plotW = W - padL - 6;
  const plotH = H - padB - padT;
  const slot = plotW / points.length;
  const barW = Math.max(Math.min(slot - 2, 36), 2);
  const ticks = [0, nice / 2, nice];
  const labelEvery = Math.ceil(points.length / 8);
  return (
    <div ref={box} style={{ position: "relative" }}>
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width={W}
        height={H}
        role="img"
        aria-label={ariaLabel}
        style={{ display: "block" }}
      >
        {ticks.map((t) => {
          const y = padT + plotH - (t / nice) * plotH;
          return (
            <g key={t}>
              <line x1={padL} x2={W - 6} y1={y} y2={y} stroke="var(--border)" strokeWidth={1} />
              <text x={padL - 6} y={y + 4} textAnchor="end" fontSize={11} fill="var(--text-3)">
                {format(t)}
              </text>
            </g>
          );
        })}
        {points.map((p, i) => {
          const h = (p.y / nice) * plotH;
          const x = padL + i * slot + (slot - barW) / 2;
          const y = padT + plotH - h;
          const r = Math.min(4, barW / 2, h);
          return (
            <g key={p.x} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={padL + i * slot} y={padT} width={slot} height={plotH} fill="transparent" />
              {h > 0 && (
                <path d={roundedTop(x, y, barW, h, r)} fill={hover === i ? "#1b64be" : "var(--series-1)"} />
              )}
              {i % labelEvery === 0 && (
                <text x={x + barW / 2} y={H - 6} textAnchor="middle" fontSize={11} fill="var(--text-3)">
                  {p.x.slice(5)}
                </text>
              )}
            </g>
          );
        })}
        <line
          x1={padL}
          x2={W - 6}
          y1={padT + plotH}
          y2={padT + plotH}
          stroke="var(--border-strong)"
          strokeWidth={1}
        />
      </svg>
      {hover !== null && points[hover] && (
        <div
          className="chart-tip"
          style={{ left: `${((padL + hover * slot + slot / 2) / W) * 100}%`, top: 0 }}
        >
          {points[hover]!.x}: {format(points[hover]!.y)}
          {points[hover]!.note ? ` · ${points[hover]!.note}` : ""}
        </div>
      )}
    </div>
  );
}

function roundedTop(x: number, y: number, w: number, h: number, r: number): string {
  return `M${x},${y + h} L${x},${y + r} Q${x},${y} ${x + r},${y} L${x + w - r},${y} Q${x + w},${y} ${x + w},${y + r} L${x + w},${y + h} Z`;
}

function niceMax(v: number): number {
  const exp = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * exp >= v) return m * exp;
  return 10 * exp;
}

export interface Dist {
  min: number;
  p50: number;
  p90: number;
  p99: number;
  mean: number;
  max: number;
}

/**
 * A distribution as a range: a thin line from min to p99, a band from p50 to p90 and a tick at
 * p50. Simulation output is a spread, so it is shown as one.
 */
export function Range({ d, max, format }: { d: Dist; max: number; format: (n: number) => string }) {
  const s = (v: number) => Math.min((v / (max || 1)) * 100, 100);
  return (
    <div>
      <div
        style={{ position: "relative", height: 14 }}
        title={`min ${format(d.min)} · p50 ${format(d.p50)} · p90 ${format(d.p90)} · p99 ${format(d.p99)}`}
      >
        <div
          style={{
            position: "absolute",
            left: `${s(d.min)}%`,
            width: `${s(d.p99) - s(d.min)}%`,
            top: 6,
            height: 2,
            background: "var(--border-strong)",
          }}
        />
        <div
          style={{
            position: "absolute",
            left: `${s(d.p50)}%`,
            width: `${Math.max(s(d.p90) - s(d.p50), 0.5)}%`,
            top: 2,
            height: 10,
            background: "var(--series-1)",
            borderRadius: 4,
          }}
        />
        <div
          style={{
            position: "absolute",
            left: `${s(d.p50)}%`,
            top: 0,
            width: 2,
            height: 14,
            background: "var(--text)",
          }}
        />
      </div>
      <div className="row faint" style={{ justifyContent: "space-between", marginTop: 3 }}>
        <span>p50 {format(d.p50)}</span>
        <span>p90 {format(d.p90)}</span>
        <span>p99 {format(d.p99)}</span>
      </div>
    </div>
  );
}
