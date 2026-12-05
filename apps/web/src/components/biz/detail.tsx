import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { cn } from "@/lib/utils";

/** Label and value pairs for a record profile. Empty values show a dash, never a blank. */
export function DetailList({ items, className, cols = 2 }: { items: [string, React.ReactNode][]; className?: string; cols?: 1 | 2 | 3 }) {
  return (
    <dl className={cn("grid gap-x-6 gap-y-3 text-sm", cols === 2 && "sm:grid-cols-2", cols === 3 && "sm:grid-cols-3", className)}>
      {items.map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-xs font-medium text-muted-foreground">{k}</dt>
          <dd className="mt-0.5 break-words">{v === null || v === undefined || v === "" ? "-" : v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function BackLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link href={href} className="mb-3 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground print:hidden">
      <ArrowLeft className="size-4" aria-hidden /> {children}
    </Link>
  );
}

/** A count that opens the records behind it. */
export function CountTile({ label, value, href, tone = "neutral", hint }: {
  label: string; value: React.ReactNode; href?: string; tone?: "neutral" | "attention" | "critical"; hint?: string;
}) {
  const inner = (
    <>
      <p className="text-sm font-medium text-muted-foreground">{label}</p>
      <p className={cn("mt-1.5 text-[26px] font-semibold leading-tight tracking-tight tabular",
        tone === "critical" && "text-critical", tone === "attention" && "text-warning")}>{value}</p>
      {hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
    </>
  );
  const cls = cn("block rounded-xl border bg-card p-4 shadow-ambient", href && "transition-shadow hover:shadow-ambient-hover",
    tone === "critical" && "border-critical-wash", tone === "attention" && "border-warning-wash");
  const name = typeof value === "string" || typeof value === "number" ? `${label}: ${value}` : undefined;
  return href ? <Link href={href} className={cls} aria-label={name}>{inner}</Link> : <div className={cls}>{inner}</div>;
}

/** A thin progress bar for basis points (0 to 10 000). */
export function Progress({ bp, className, label }: { bp: number; className?: string; label?: string }) {
  const pct = Math.max(0, Math.min(100, bp / 100));
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-full bg-muted", className)} role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className="h-full rounded-full bg-series-1" style={{ width: `${pct}%` }} />
    </div>
  );
}
