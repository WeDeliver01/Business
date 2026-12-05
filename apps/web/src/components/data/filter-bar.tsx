"use client";
import { X } from "lucide-react";
import { Input, Select } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** One row of filters above the content they scope. */
export function FilterBar({ children, onClear, active }: { children: React.ReactNode; onClear?: () => void; active?: boolean }) {
  return (
    <div className="mb-5 flex flex-wrap items-end gap-3">
      {children}
      {active && onClear && (
        <button type="button" onClick={onClear} className="inline-flex h-10 items-center gap-1 rounded-md px-2 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
          <X className="size-4" aria-hidden /> Clear
        </button>
      )}
    </div>
  );
}

export function FilterSelect({ label, value, onChange, options, className }: {
  label: string; value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; className?: string;
}) {
  const id = `f-${label.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <div className={cn("grid gap-1", className)}>
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">{label}</label>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="h-9 min-w-40">
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </Select>
    </div>
  );
}

export function FilterDate({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const id = `f-${label.toLowerCase().replace(/\W+/g, "-")}`;
  return (
    <div className="grid gap-1">
      <label htmlFor={id} className="text-xs font-medium text-muted-foreground">{label}</label>
      <Input id={id} type="date" value={value} onChange={(e) => onChange(e.target.value)} className="h-9 w-40" />
    </div>
  );
}

export function FilterSearch({ value, onChange, placeholder = "Search" }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="grid gap-1">
      <label htmlFor="f-search" className="text-xs font-medium text-muted-foreground">Search</label>
      <Input id="f-search" type="search" defaultValue={value} placeholder={placeholder} className="h-9 w-56"
        onKeyDown={(e) => { if (e.key === "Enter") onChange((e.target as HTMLInputElement).value); }}
        onBlur={(e) => onChange(e.target.value)} />
    </div>
  );
}
