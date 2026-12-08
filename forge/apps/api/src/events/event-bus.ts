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
  private readonly closers = new Set<() => void>();
  private stopped = false;
  private retrying = false;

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
    try {
      await client.connect();
      await client.query("LISTEN forge_events");
    } catch (err) {
      await client.end().catch(() => undefined);
      this.reconnect();
      throw err;
    }
    this.client = client;
  }

  /** Retries every two seconds until LISTEN succeeds, so a database blip at boot is not permanent. */
  private reconnect(): void {
    if (this.stopped || this.retrying) return;
    this.client = null;
    this.retrying = true;
    setTimeout(() => {
      this.retrying = false;
      void this.start().catch(() => undefined);
    }, 2000).unref();
  }

  subscribe(fn: (n: EventNotice) => void): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  /** Called once when the bus stops, so long-lived streams can end and let the server close. */
  onClose(fn: () => void): () => void {
    this.closers.add(fn);
    return () => this.closers.delete(fn);
  }

  async stop(): Promise<void> {
    this.stopped = true;
    for (const fn of this.closers) fn();
    this.closers.clear();
    const c = this.client;
    this.client = null;
    await c?.end().catch(() => undefined);
  }
}
