import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import type { Redis } from "ioredis";

export interface CachedResponse {
  storedAt: number;
  provider: string;
  model: string;
  text: string;
  toolCalls: Array<{ id: string; name: string; arguments: unknown }>;
  structured?: unknown;
  stopReason: string;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
  sourceRequestId: string;
  costUsd: number | null;
}

/** Values are AES-256-GCM encrypted when FORGE_CACHE_KEY is set, so a Redis dump does not expose prompts or code. */
export class ValueCipher {
  private readonly key: Buffer | null;
  constructor(keyBase64?: string) {
    this.key = keyBase64 ? Buffer.from(keyBase64, "base64") : null;
    if (this.key && this.key.length !== 32)
      throw new Error("FORGE_CACHE_KEY must be 32 bytes, base64 encoded");
  }
  seal(plain: string): string {
    if (!this.key) return `p:${plain}`;
    const iv = randomBytes(12);
    const c = createCipheriv("aes-256-gcm", this.key, iv);
    const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
    return `e:${Buffer.concat([iv, c.getAuthTag(), body]).toString("base64")}`;
  }
  open(sealed: string): string | null {
    if (sealed.startsWith("p:")) return sealed.slice(2);
    if (!sealed.startsWith("e:") || !this.key) return null;
    const raw = Buffer.from(sealed.slice(2), "base64");
    try {
      const d = createDecipheriv("aes-256-gcm", this.key, raw.subarray(0, 12));
      d.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8");
    } catch {
      return null;
    }
  }
}

export class ExactCache {
  constructor(
    private readonly redis: Redis,
    private readonly cipher: ValueCipher,
  ) {}

  async get(key: string): Promise<CachedResponse | null> {
    const raw = await this.redis.get(key);
    if (!raw) return null;
    const plain = this.cipher.open(raw);
    if (!plain) return null;
    return JSON.parse(plain) as CachedResponse;
  }

  async set(key: string, value: CachedResponse, ttlSeconds: number): Promise<void> {
    await this.redis.set(key, this.cipher.seal(JSON.stringify(value)), "EX", ttlSeconds);
  }

  /** Removes every cached response for a project, e.g. after a push webhook or a policy change. */
  async invalidateProject(tenantId: string, projectId: string): Promise<number> {
    return deleteByPattern(this.redis, `forge:cache:${tenantId}:${projectId}:*`);
  }
}

export async function deleteByPattern(redis: Redis, pattern: string): Promise<number> {
  let cursor = "0";
  let removed = 0;
  do {
    const [next, keys] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 500);
    cursor = next;
    if (keys.length) removed += await redis.del(...keys);
  } while (cursor !== "0");
  return removed;
}
