import pg from "pg";

export interface EventNotice {
  id: string;
  tenantId: string;
  projectId: string | null;
  eventType: string;
}

/**
 * One LISTEN connection per API process, fanned out to subscribers. The notification carries ids
 * only; subscribers read the event itself through row-level security.
 */
export class EventBus {
  private client: pg.Client | null = null;
  private readonly subscribers = new Set<(n: EventNotice) => void>();
  private stopped = false;

  constructor(private readonly connectionString: string) {}

  async start(): Promise<void> {
    if (this.client || this.stopped) return;
    const client = new pg.Client({
      connectionString: this.connectionString,
      application_name: "forge-events",
    });
    client.on("notification", (msg) => {
      if (!msg.payload) return;
      try {
        const n = JSON.parse(msg.payload) as EventNotice;
        for (const s of this.subscribers) s(n);
      } catch {
        /* malformed payloads are ignored */
      }
    });
    client.on("error", () => this.reconnect());
    client.on("end", () => this.reconnect());
    await client.connect();
    await client.query("LISTEN forge_events");
    this.client = client;
  }

  private reconnect(): void {
    if (this.stopped) return;
    this.client = null;
    setTimeout(() => void this.start().catch(() => this.reconnect()), 2000).unref();
  }

  subscribe(fn: (n: EventNotice) => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const c = this.client;
    this.client = null;
    await c?.end().catch(() => undefined);
  }
}
