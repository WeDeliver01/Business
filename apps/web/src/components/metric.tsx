import { ArrowDownRight, ArrowUpRight, Info } from "lucide-react";
import Link from "next/link";
import type { Schemas } from "@/lib/api/client";
import { drillHref } from "@/lib/drill";
import { money, pct } from "@/lib/format";
import { cn } from "@/lib/utils";

export type Metric = Schemas["Metric"];

/** Metrics where a rise is bad news, so the delta colours the other way. */
const upIsBad = new Set(["monthly_burn", "receivables_overdue", "payables", "payables_due_7", "vat_position", "unreconciled"]);

export function formatMetric(m: Pick<Metric, "unit" | "value">, whole = false): string {
  if (m.value === null || m.value === undefined) return "-";
  switch (m.unit) {
    case "cents": return money(m.value, { whole });
    case "bp": return pct(m.value);
    case "tenths_of_month": return m.value >= 360 ? "36+ months" : `${(m.value / 10).toFixed(1)} months`;
    case "count": return m.value.toLocaleString("en-ZA");
    default: return String(m.value);
  }
}

function Delta({ m }: { m: Metric }) {
  if (m.previous === null || m.previous === undefined || m.value === null || m.value === undefined) return null;
  const diff = m.value - m.previous;
  if (diff === 0) return <span className="text-xs text-muted-foreground">No change</span>;
  const good = upIsBad.has(m.key) ? diff < 0 : diff > 0;
  const Icon = diff > 0 ? ArrowUpRight : ArrowDownRight;
  const shown = m.unit === "bp" ? `${(Math.abs(diff) / 100).toFixed(1)} pts` : m.unit === "cents" ? money(Math.abs(diff), { whole: true }) : Math.abs(diff).toString();
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-xs font-semibold", good ? "text-good" : "text-critical")}>
      <Icon className="size-3.5" aria-hidden />
      {shown}
      <span className="sr-only">{diff > 0 ? "higher" : "lower"} than the comparison period</span>
    </span>
  );
}

/** A labelled figure that always explains itself: a hint, a comparison, and a link to the rows behind it. */
export function MetricTile({ m, businessId, className }: { m: Metric; businessId: string; className?: string }) {
  const href = drillHref(businessId, m.drill);
  const inner = (
    <>
      <div className="flex items-start justify-between gap-2">
        <p className="text-sm font-medium text-muted-foreground">{m.label}</p>
        {m.hint && <span title={m.hint}><Info className="size-3.5 text-on-primary-container" aria-label={m.hint} /></span>}
      </div>
      <p className="mt-2 text-[26px] font-semibold leading-tight tracking-tight">{formatMetric(m, true)}</p>
      <div className="mt-1.5 flex min-h-5 items-center gap-2"><Delta m={m} /></div>
    </>
  );
  const cls = cn("block rounded-xl border bg-card p-5 shadow-ambient transition-shadow", href && "hover:shadow-ambient-hover", className);
  return href ? <Link href={href} className={cls} aria-label={`${m.label}: ${formatMetric(m)}. View the transactions.`}>{inner}</Link> : <div className={cls}>{inner}</div>;
}
