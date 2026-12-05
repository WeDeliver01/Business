import { money, pct } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Actual against budget as a thin bar: neutral below 90%, warning to 100%, critical over. */
export function BudgetBar({ actual, budget, label }: { actual: number; budget: number | null; label: string }) {
  if (!budget) return <span className="tabular">{money(actual)}</span>;
  const ratio = actual / budget;
  return (
    <div className="grid min-w-32 gap-1">
      <span className="tabular text-right text-sm">{money(actual)} <span className="text-xs text-muted-foreground">of {money(budget, { whole: true })}</span></span>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`${label}: ${pct(Math.round(ratio * 10000), 0)} of budget`}>
        <div className={cn("h-full rounded-full", ratio > 1 ? "bg-critical-mark" : ratio > 0.9 ? "bg-warning-mark" : "bg-series-1")} style={{ width: `${Math.min(100, ratio * 100)}%` }} />
      </div>
    </div>
  );
}
