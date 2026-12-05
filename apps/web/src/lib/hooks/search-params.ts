"use client";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCallback, useMemo } from "react";

/**
 * Filters live in the URL, so a drill link, a bookmark and the back button all reproduce the
 * same view. Empty values are dropped rather than sent.
 */
export function useFilters<K extends string>(keys: readonly K[]) {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const values = useMemo(() => {
    const v = {} as Record<K, string>;
    for (const k of keys) v[k] = sp.get(k) ?? "";
    return v;
  }, [sp, keys]);
  const set = useCallback(
    (patch: Partial<Record<K, string>>) => {
      const next = new URLSearchParams(sp.toString());
      for (const [k, v] of Object.entries(patch) as [string, string | undefined][]) {
        if (v) next.set(k, v);
        else next.delete(k);
      }
      const qs = next.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [sp, router, pathname],
  );
  /** Only the non-empty values, typed for an API query. */
  const query = useMemo(() => Object.fromEntries(Object.entries(values).filter(([, v]) => v)) as Partial<Record<K, string>>, [values]);
  return { values, set, query };
}
