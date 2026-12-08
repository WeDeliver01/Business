import { ModelError } from "./errors.js";

export interface CircuitOptions {
  failureThreshold: number;
  openMs: number;
}

/** Per-provider breaker: after repeated transient failures, stop sending traffic for a while. */
export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;
  private trialInFlight = false;

  constructor(
    readonly provider: string,
    private readonly opts: CircuitOptions = { failureThreshold: 5, openMs: 30_000 },
    private readonly now: () => number = Date.now,
  ) {}

  get state(): "closed" | "open" | "half_open" {
    if (this.openedAt === null) return "closed";
    return this.now() - this.openedAt >= this.opts.openMs ? "half_open" : "open";
  }

  canRequest(): boolean {
    const s = this.state;
    if (s === "closed") return true;
    if (s === "half_open" && !this.trialInFlight) return true;
    return false;
  }

  begin(): void {
    if (this.state === "half_open") this.trialInFlight = true;
  }

  success(): void {
    this.failures = 0;
    this.openedAt = null;
    this.trialInFlight = false;
  }

  failure(): void {
    this.trialInFlight = false;
    if (this.state === "half_open") {
      this.openedAt = this.now();
      return;
    }
    this.failures += 1;
    if (this.failures >= this.opts.failureThreshold) this.openedAt = this.now();
  }
}

/** Caps concurrent calls per provider so fan-out queues instead of tripping rate limits. */
export class Semaphore {
  private active = 0;
  private readonly waiters: Array<() => void> = [];
  constructor(private readonly limit: number) {}

  async acquire(): Promise<() => void> {
    if (this.active >= this.limit) await new Promise<void>((resolve) => this.waiters.push(resolve));
    this.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active -= 1;
      this.waiters.shift()?.();
    };
  }

  get inUse(): number {
    return this.active;
  }
}

export interface RetryOptions {
  maxAttempts: number;
  baseMs: number;
  maxMs: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

/** Bounded exponential backoff with full jitter, for retryable errors only. */
export async function withRetry<T>(
  fn: (attempt: number) => Promise<T>,
  opts: RetryOptions,
  onRetry?: (err: ModelError, attempt: number, delayMs: number) => void,
): Promise<{ value: T; attempts: number }> {
  const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const random = opts.random ?? Math.random;
  let attempt = 0;
  for (;;) {
    attempt += 1;
    try {
      return { value: await fn(attempt), attempts: attempt };
    } catch (err) {
      const e =
        err instanceof ModelError
          ? err
          : new ModelError("provider_unavailable", String((err as Error)?.message ?? err));
      if (!e.retryable || attempt >= opts.maxAttempts) {
        (e as ModelError & { attempts?: number }).attempts = attempt;
        throw e;
      }
      const cap = Math.min(opts.maxMs, opts.baseMs * 2 ** (attempt - 1));
      const delay = Math.max(e.retryAfterMs ?? 0, Math.floor(random() * cap));
      onRetry?.(e, attempt, delay);
      await sleep(delay);
    }
  }
}
