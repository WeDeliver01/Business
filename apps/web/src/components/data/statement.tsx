import Link from "next/link";
import type { Schemas } from "@/lib/api/client";
import { drillHref } from "@/lib/drill";
import { money } from "@/lib/format";
import { cn } from "@/lib/utils";

type Section = Schemas["ReportsSection"];

/** A statement section: its account lines, each a link to the journal lines behind it, and a total. */
export function StatementSection({ section, businessId, sign = 1, compare }: {
  section: Section; businessId: string; sign?: 1 | -1; compare?: Section | null;
}) {
  const prior = new Map((compare?.lines ?? []).map((l) => [l.account_id ?? l.name, l.amount_cents]));
  const totalHref = drillHref(businessId, section.drill);
  return (
    <tbody>
      <tr>
        <th colSpan={compare ? 3 : 2} scope="rowgroup" className="label-caps pb-2 pt-6 text-left text-[11px] text-on-tertiary-fixed-variant">{section.label}</th>
      </tr>
      {(section.lines ?? []).map((l) => {
        const href = drillHref(businessId, l.drill);
        return (
          <tr key={l.account_id ?? l.name} className="border-b border-border/70 hover:bg-muted/60">
            <td className="py-2 pl-3 pr-4 text-sm">
              {l.code && <span className="tabular mr-2 text-xs text-muted-foreground">{l.code}</span>}
              {href ? <Link href={href} className="hover:underline">{l.name}</Link> : l.name}
            </td>
            <td className="tabular py-2 text-right text-sm">{money(sign * l.amount_cents)}</td>
            {compare && <td className="tabular py-2 pl-6 text-right text-sm text-muted-foreground">{money(sign * (prior.get(l.account_id ?? l.name) ?? 0))}</td>}
          </tr>
        );
      })}
      {(section.lines ?? []).length === 0 && (
        <tr><td className="py-2 pl-3 text-sm text-muted-foreground" colSpan={compare ? 3 : 2}>Nothing posted</td></tr>
      )}
      <tr className="border-b border-foreground/20">
        <td className="py-2.5 pl-3 text-sm font-semibold">{totalHref ? <Link href={totalHref} className="hover:underline">Total {section.label.toLowerCase()}</Link> : `Total ${section.label.toLowerCase()}`}</td>
        <td className="tabular py-2.5 text-right text-sm font-semibold">{money(sign * section.total_cents)}</td>
        {compare && <td className="tabular py-2.5 pl-6 text-right text-sm font-semibold text-muted-foreground">{money(sign * compare.total_cents)}</td>}
      </tr>
    </tbody>
  );
}

export function StatementTotal({ label, cents, compare, strong, note }: { label: string; cents: number; compare?: number | null; strong?: boolean; note?: string }) {
  return (
    <tbody>
      <tr className={cn(strong ? "bg-muted/70" : "")}>
        <td className={cn("py-3 pl-3 text-sm", strong ? "font-bold" : "font-semibold")}>
          {label}{note && <span className="ml-2 text-xs font-normal text-muted-foreground">{note}</span>}
        </td>
        <td className={cn("tabular py-3 text-right text-sm", strong ? "font-bold" : "font-semibold")}>{money(cents)}</td>
        {compare !== undefined && <td className="tabular py-3 pl-6 text-right text-sm font-semibold text-muted-foreground">{compare === null ? "-" : money(compare)}</td>}
      </tr>
    </tbody>
  );
}

export function StatementTable({ children, compareLabel, currentLabel }: { children: React.ReactNode; compareLabel?: string; currentLabel?: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[480px] border-collapse">
        <thead>
          <tr>
            <th className="w-full" />
            <th scope="col" className="label-caps whitespace-nowrap pb-1 text-right text-[11px] text-muted-foreground">{currentLabel ?? "Amount"}</th>
            {compareLabel && <th scope="col" className="label-caps whitespace-nowrap pb-1 pl-6 text-right text-[11px] text-muted-foreground">{compareLabel}</th>}
          </tr>
        </thead>
        {children}
      </table>
    </div>
  );
}
