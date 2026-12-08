"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorText } from "./api";
import { useLive, type ForgeEvent } from "./live";

export interface Loaded<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  reload: () => void;
}

/**
 * GET with reload. `live` refetches (debounced) when a matching event arrives on the stream, so
 * pages stay current without polling; `intervalMs` is a fallback for data with no event.
 */
export function useApi<T>(
  path: string | null,
  opts: { live?: boolean | ((e: ForgeEvent) => boolean); intervalMs?: number } = {},
): Loaded<T> {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(Boolean(path));
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const { subscribe } = useLive();
  const liveRef = useRef(opts.live);
  liveRef.current = opts.live;

  useEffect(() => {
    if (!path) return;
    let cancelled = false;
    setLoading(true);
    api
      .get<T>(path)
      .then((d) => {
        if (!cancelled) {
          setData(d);
          setError(null);
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(errorText(e));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [path, tick]);

  useEffect(() => {
    if (!opts.live) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = subscribe((e) => {
      const l = liveRef.current;
      if (!l || (typeof l === "function" && !l(e))) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(reload, 400);
    });
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [Boolean(opts.live), subscribe, reload]);

  useEffect(() => {
    if (!opts.intervalMs) return;
    const id = setInterval(reload, opts.intervalMs);
    return () => clearInterval(id);
  }, [opts.intervalMs, reload]);

  return { data, error, loading, reload };
}

/** Runs a write, tracking busy and error state. */
export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(
    async (...args: A): Promise<R | undefined> => {
      setBusy(true);
      setError(null);
      try {
        return await fn(...args);
      } catch (e) {
        setError(errorText(e));
        return undefined;
      } finally {
        setBusy(false);
      }
    },
    [fn],
  );
  return { run, busy, error, setError };
}

export interface Me {
  user: { id: string; tenantId: string; role: string; email: string; name: string };
  providerMode: "live" | "scripted";
  sandboxMode: string;
}
