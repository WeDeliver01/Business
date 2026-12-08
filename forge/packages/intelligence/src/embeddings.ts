import { createHash } from "node:crypto";
import type OpenAI from "openai";
import type { Redis } from "ioredis";
import { EMBEDDING_DIMENSIONS } from "@forge/database";

export interface Embedder {
  /** Identifies the model and version; part of every embedding cache key and stored vector. */
  readonly id: string;
  readonly dimensions: number;
  embed(texts: string[]): Promise<number[][]>;
}

function normalise(v: number[]): number[] {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

/**
 * A deterministic lexical embedder (signed feature hashing of words and word pairs). It needs no
 * provider and is good at near-duplicate wording, not at paraphrase. Use the OpenAI embedder for
 * semantic retrieval in production; this one keeps development, tests and offline mode working.
 */
export class HashingEmbedder implements Embedder {
  readonly id = "forge-hash-v1";
  readonly dimensions = EMBEDDING_DIMENSIONS;

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((t) => this.one(t));
  }

  private one(text: string): number[] {
    const v = new Array<number>(this.dimensions).fill(0);
    const words = text.toLowerCase().match(/[a-z0-9_]+/g) ?? [];
    const features = [...words, ...words.slice(1).map((w, i) => `${words[i]} ${w}`)];
    for (const f of features) {
      const h = createHash("md5").update(f).digest();
      const idx = h.readUInt32LE(0) % this.dimensions;
      v[idx]! += h[4]! & 1 ? 1 : -1;
    }
    return normalise(v);
  }
}

export class OpenAIEmbedder implements Embedder {
  readonly dimensions = EMBEDDING_DIMENSIONS;
  readonly id: string;
  constructor(
    private readonly client: OpenAI,
    private readonly model: string,
  ) {
    this.id = `openai:${model}:${EMBEDDING_DIMENSIONS}`;
  }

  async embed(texts: string[]): Promise<number[][]> {
    const res = await this.client.embeddings.create({
      model: this.model,
      input: texts,
      dimensions: this.dimensions,
    });
    return res.data.sort((a, b) => a.index - b.index).map((d) => d.embedding);
  }
}

/** Caches embeddings by embedder id and content hash. Identical text is never embedded twice. */
export class CachedEmbedder implements Embedder {
  readonly id: string;
  readonly dimensions: number;
  constructor(
    private readonly inner: Embedder,
    private readonly redis: Redis | null,
    private readonly ttlSeconds = 30 * 24 * 3600,
  ) {
    this.id = inner.id;
    this.dimensions = inner.dimensions;
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (!this.redis) return this.inner.embed(texts);
    const keys = texts.map(
      (t) => `forge:embedding:${this.id}:${createHash("sha256").update(t).digest("hex")}`,
    );
    const cached = texts.length ? await this.redis.mget(...keys) : [];
    const missing = texts.map((t, i) => ({ t, i })).filter(({ i }) => !cached[i]);
    const fresh = missing.length ? await this.inner.embed(missing.map((m) => m.t)) : [];
    const out = cached.map((c) => (c ? (JSON.parse(c) as number[]) : null));
    const pipe = this.redis.pipeline();
    missing.forEach((m, j) => {
      out[m.i] = fresh[j]!;
      pipe.set(keys[m.i]!, JSON.stringify(fresh[j]), "EX", this.ttlSeconds);
    });
    if (missing.length) await pipe.exec();
    return out as number[][];
  }
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

export function toVectorLiteral(v: number[]): string {
  return `[${v.map((x) => Number(x.toFixed(6))).join(",")}]`;
}
