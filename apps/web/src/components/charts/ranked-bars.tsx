import Link from "next/link";
import { type Drill, drillHref } from "@/lib/drill";
import { money } from "@/lib/format";

/**
 * Horizontal bars for a ranked list (top customers, largest expenses). Built in HTML so each
 * bar is a real link with a real focus state; the value is printed at the bar's end.
 */
export function RankedBars({ items, businessId, color = "var(--color-series-1)", empty }: {
  items: { id: string; name: string; amount_cents: number; drill?: Drill | null }[];
  businessId: string;
  color?: string;
  empty: string;
}) {
  if (items.length === 0) return <p className="py-6 text-sm text-muted-foreground">{empty}</p>;
  const max = Math.max(...items.map((i) => Math.abs(i.amount_cents)), 1);
  return (
    <ul className="grid gap-3">
      {items.map((i) => {
        const href = drillHref(businessId, i.drill);
        const body = (
          <>
            <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
              <span className="truncate">{i.name}</span>
              <span className="tabular font-semibold">{money(i.amount_cents, { whole: true })}</span>
            </div>
            <div className="h-2 rounded-full bg-muted">
              <div className="h-2 rounded-full" style={{ width: `${Math.max(2, (Math.abs(i.amount_cents) / max) * 100)}%`, background: color }} />
            </div>
          </>
        );
        return (
          <li key={i.id}>
            {href ? <Link href={href} className="block rounded-md p-1 -m-1 hover:bg-muted/70">{body}</Link> : body}
          </li>
        );
      })}
    </ul>
  );
}
