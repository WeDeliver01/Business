import type { ModelUsage } from "@forge/contracts";

export interface ModelPrice {
  provider: string;
  model: string;
  inputPerMtok: number;
  outputPerMtok: number;
  cacheWritePerMtok: number;
  cacheReadPerMtok: number;
}

export interface PricingSnapshot {
  version: string;
  prices: ModelPrice[];
}

/**
 * Applies one pricing version. A model without a price gives cost null: the call is still recorded,
 * with an explicit unknown cost, rather than being guessed at.
 */
export class PricingTable {
  private readonly byKey: Map<string, ModelPrice>;
  constructor(readonly snapshot: PricingSnapshot) {
    this.byKey = new Map(snapshot.prices.map((p) => [`${p.provider}:${p.model}`, p]));
  }

  get version(): string {
    return this.snapshot.version;
  }

  price(provider: string, model: string): ModelPrice | undefined {
    return this.byKey.get(`${provider}:${model}`);
  }

  cost(provider: string, model: string, usage: ModelUsage): number | null {
    const p = this.price(provider, model);
    if (!p) return null;
    const usd =
      (usage.inputTokens * p.inputPerMtok +
        usage.outputTokens * p.outputPerMtok +
        usage.cacheWriteTokens * p.cacheWritePerMtok +
        usage.cacheReadTokens * p.cacheReadPerMtok) /
      1_000_000;
    return Math.round(usd * 1e6) / 1e6;
  }

  /** Worst-case estimate used to reserve budget before dispatch: full output allowance, no cache reads. */
  estimate(provider: string, model: string, inputTokens: number, maxOutputTokens: number): number | null {
    return this.cost(provider, model, {
      inputTokens,
      outputTokens: maxOutputTokens,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    });
  }
}

export function estimateTokens(text: string): number {
  // Conservative for code and English: about 3.5 characters per token.
  return Math.ceil(text.length / 3.5);
}

/**
 * Published first-party Claude API prices (USD per million tokens) as of November 2026.
 * Cache writes use the 5-minute TTL rate (1.25x input). Claude Haiku 5.5 is listed at its
 * rate for prompts up to 100K tokens. OpenAI prices are not seeded: add them with a new
 * pricing version once the models you route to are chosen.
 */
export const DEFAULT_PRICING: PricingSnapshot = {
  version: "2026-11-claude-api",
  prices: [
    {
      provider: "anthropic",
      model: "claude-opus-5-5",
      inputPerMtok: 4,
      outputPerMtok: 20,
      cacheWritePerMtok: 5,
      cacheReadPerMtok: 0.2,
    },
    {
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      inputPerMtok: 2,
      outputPerMtok: 10,
      cacheWritePerMtok: 2.5,
      cacheReadPerMtok: 0.1,
    },
    {
      provider: "anthropic",
      model: "claude-haiku-5-5",
      inputPerMtok: 0.1,
      outputPerMtok: 0.5,
      cacheWritePerMtok: 0.125,
      cacheReadPerMtok: 0.01,
    },
    {
      provider: "anthropic",
      model: "claude-fable-5-2",
      inputPerMtok: 8,
      outputPerMtok: 40,
      cacheWritePerMtok: 10,
      cacheReadPerMtok: 0.2,
    },
    {
      provider: "scripted",
      model: "scripted-small",
      inputPerMtok: 0.1,
      outputPerMtok: 0.5,
      cacheWritePerMtok: 0,
      cacheReadPerMtok: 0.01,
    },
    {
      provider: "scripted",
      model: "scripted-medium",
      inputPerMtok: 2,
      outputPerMtok: 10,
      cacheWritePerMtok: 0,
      cacheReadPerMtok: 0.1,
    },
    {
      provider: "scripted",
      model: "scripted-large",
      inputPerMtok: 4,
      outputPerMtok: 20,
      cacheWritePerMtok: 0,
      cacheReadPerMtok: 0.2,
    },
  ],
};
