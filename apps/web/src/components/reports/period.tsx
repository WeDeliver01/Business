"use client";
import { FilterDate, FilterSelect } from "@/components/data/filter-bar";
import { addDays, addMonths, financialYearStart, startOfMonth, today } from "@/lib/format";

/** Named periods resolved against the business's financial year. */
export function presets(fyEndMonth: number) {
  const t = today();
  const som = startOfMonth(t);
  const fy = financialYearStart(t, fyEndMonth);
  const q = `${t.slice(0, 4)}-${String(Math.floor((Number(t.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, "0")}-01`;
  return [
    { key: "fytd", label: "Financial year to date", from: fy, to: t },
    { key: "this_month", label: "This month", from: som, to: t },
    { key: "last_month", label: "Last month", from: addMonths(som, -1), to: addDays(som, -1) },
    { key: "this_quarter", label: "This quarter", from: q, to: t },
    { key: "last_fy", label: "Last financial year", from: addMonths(fy, -12), to: addDays(fy, -1) },
    { key: "last_12", label: "Last 12 months", from: addMonths(addDays(t, 1), -12), to: t },
  ];
}

export function PeriodPicker({ from, to, fyEndMonth, onChange }: { from: string; to: string; fyEndMonth: number; onChange: (v: { from: string; to: string }) => void }) {
  const list = presets(fyEndMonth);
  const match = list.find((p) => p.from === from && p.to === to)?.key ?? "";
  return (
    <>
      <FilterSelect label="Period" value={match} onChange={(k) => { const p = list.find((x) => x.key === k); if (p) onChange({ from: p.from, to: p.to }); }}
        options={[...(match ? [] : [{ value: "", label: "Custom" }]), ...list.map((p) => ({ value: p.key, label: p.label }))]} />
      <FilterDate label="From" value={from} onChange={(v) => onChange({ from: v, to })} />
      <FilterDate label="To" value={to} onChange={(v) => onChange({ from, to: v })} />
    </>
  );
}
