"use client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

export interface ForgeEvent {
  eventId: string;
  eventType: string;
  occurredAt: string;
  projectId: string | null;
  workflowId: string | null;
  taskId: string | null;
  actor: { type: string; id: string; name?: string };
  data: Record<string, unknown>;
}

type Listener = (e: ForgeEvent) => void;

interface LiveState {
  connected: boolean;
  recent: ForgeEvent[];
  subscribe(fn: Listener): () => void;
}

const LiveContext = createContext<LiveState>({
  connected: false,
  recent: [],
  subscribe: () => () => undefined,
});

/**
 * One server-sent event stream per tab. If the stream drops, the browser reconnects with
 * Last-Event-ID; the API re-reads each event under row-level security before sending it.
 */
export function LiveProvider({ children }: { children: ReactNode }) {
  const [connected, setConnected] = useState(false);
  const [recent, setRecent] = useState<ForgeEvent[]>([]);
  const listeners = useRef(new Set<Listener>());

  useEffect(() => {
    const es = new EventSource("/api/v1/events/stream");
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.addEventListener("forge", (msg) => {
      try {
        const e = JSON.parse((msg as MessageEvent<string>).data) as ForgeEvent;
        setRecent((r) => [e, ...r].slice(0, 200));
        for (const l of listeners.current) l(e);
      } catch {
        /* ignore malformed frames */
      }
    });
    return () => es.close();
  }, []);

  const subscribe = useCallback((fn: Listener) => {
    listeners.current.add(fn);
    return () => {
      listeners.current.delete(fn);
    };
  }, []);
  const value = useMemo<LiveState>(() => ({ connected, recent, subscribe }), [connected, recent, subscribe]);
  return <LiveContext.Provider value={value}>{children}</LiveContext.Provider>;
}

export function useLive(): LiveState {
  return useContext(LiveContext);
}
