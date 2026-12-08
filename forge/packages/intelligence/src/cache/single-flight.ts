import { randomUUID } from "node:crypto";
import type { Redis } from "ioredis";

/**
 * Coalesces identical expensive calls. Within a process, callers share one promise. Across
 * processes, the first caller takes a short Redis lock; the others wait for the cached result
 * and fall through to their own call if it does not appear in time.
 */
export class SingleFlight {
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(
    private readonly redis: Redis | null,
    private readonly opts: { lockMs: number; waitMs: number; pollMs: number } = {
      lockMs: 120_000,
      waitMs: 60_000,
      pollMs: 150,
    },
  ) {}

  async run<T>(
    key: string,
    lockKeyName: string,
    readCached: () => Promise<T | null>,
    fn: () => Promise<T>,
  ): Promise<{ value: T; shared: boolean }> {
    const local = this.inflight.get(key) as Promise<T> | undefined;
    if (local) return { value: await local, shared: true };

    const work = (async (): Promise<{ value: T; shared: boolean }> => {
      if (!this.redis) return { value: await fn(), shared: false };
      const token = randomUUID();
      const got = await this.redis.set(lockKeyName, token, "PX", this.opts.lockMs, "NX");
      if (got === "OK") {
        try {
          return { value: await fn(), shared: false };
        } finally {
          await this.redis.eval(
            "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
            1,
            lockKeyName,
            token,
          );
        }
      }
      const deadline = Date.now() + this.opts.waitMs;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, this.opts.pollMs));
        const cached = await readCached();
        if (cached !== null) return { value: cached, shared: true };
        if (!(await this.redis.exists(lockKeyName))) break;
      }
      return { value: await fn(), shared: false };
    })();

    const shared = work.then((r) => r.value);
    // Followers handle the rejection themselves; this keeps an unobserved copy from crashing the process.
    shared.catch(() => undefined);
    this.inflight.set(key, shared);
    try {
      return await work;
    } finally {
      this.inflight.delete(key);
    }
  }
}
