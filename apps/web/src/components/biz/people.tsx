"use client";
import { Select } from "@/components/ui/input";
import { $api } from "@/lib/api/client";
import { useBiz, useCan, useMe } from "@/lib/hooks/business";
import { cn } from "@/lib/utils";

/** Active members to pick from. People without members.view can only pick themselves. */
export function usePeople() {
  const { path } = useBiz();
  const can = useCan();
  const { data: me } = useMe();
  const q = $api.useQuery("get", "/api/v1/businesses/{businessID}/members", { params: { path } }, { enabled: can("members.view"), staleTime: 5 * 60_000 });
  const list = (q.data?.data ?? []).filter((m) => m.status === "active").map((m) => ({ id: m.user_id, name: m.full_name }));
  if (list.length === 0 && me) return [{ id: me.id, name: me.full_name }];
  return list;
}

export function PersonSelect({ id, value, onChange, none = "Unassigned", className, extra = [], "aria-label": ariaLabel }: {
  id: string; value: string; onChange: (v: string) => void; none?: string | false; className?: string; extra?: [string, string][]; "aria-label"?: string;
}) {
  const people = usePeople();
  return (
    <Select id={id} aria-label={ariaLabel} value={value} onChange={(e) => onChange(e.target.value)} className={className}>
      {none !== false && <option value="">{none}</option>}
      {extra.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
    </Select>
  );
}

export function Avatar({ name, className }: { name?: string | null; className?: string }) {
  const initials = (name ?? "").split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  return (
    <span aria-hidden className={cn("grid size-8 shrink-0 place-items-center rounded-full bg-secondary-container text-xs font-semibold text-on-secondary-container", className)}>
      {initials || "?"}
    </span>
  );
}
