import { describe, expect, it } from "vitest";
import type { NormalizedModelRequest } from "@forge/contracts";
import {
  CircuitBreaker,
  HashingEmbedder,
  ModelError,
  PricingTable,
  DEFAULT_PRICING,
  ValueCipher,
  categorise,
  cosine,
  decideCache,
  exactCacheKey,
  resolveRoute,
  toAnthropicMessages,
  toOpenAIInput,
  withRetry,
  type RoutingPolicy,
} from "./index.js";

const base: NormalizedModelRequest = {
  requestId: "r1",
  tenantId: "t1",
  projectId: "p1",
  purpose: "explain architecture",
  workloadClass: "standard_coding",
  systemInstructions: "You are a careful engineer.",
  messages: [{ role: "user", content: "How does auth work?" }],
  maxOutputTokens: 1000,
  dataClassification: "internal",
};

describe("exact cache key", () => {
  it("changes with every input that can change the answer", () => {
    const k = exactCacheKey(base, "anthropic", "m");
    const variants: Partial<NormalizedModelRequest>[] = [
      { projectId: "p2" },
      { tenantId: "t2" },
      { promptVersion: "v2" },
      { agentVersion: 3 },
      { contextFingerprint: "sha:abc" },
      { responseSchema: { name: "x", schema: {} } },
      { dataClassification: "confidential" },
      { systemInstructions: "Different." },
      { tools: [{ name: "repo.read_file", description: "", inputSchema: {} }] },
    ];
    for (const v of variants) expect(exactCacheKey({ ...base, ...v }, "anthropic", "m")).not.toBe(k);
    expect(exactCacheKey(base, "openai", "m")).not.toBe(k);
    expect(exactCacheKey(base, "anthropic", "m2")).not.toBe(k);
    expect(exactCacheKey({ ...base }, "anthropic", "m")).toBe(k);
    expect(k.startsWith("forge:cache:t1:p1:exact:")).toBe(true);
  });
});

describe("cache eligibility", () => {
  it("bypasses unsafe request classes", () => {
    expect(decideCache({ ...base, purpose: "deploy production" }).exact).toBe(false);
    expect(decideCache({ ...base, purpose: "migration plan" }).exact).toBe(false);
    expect(decideCache({ ...base, purpose: "security review" }).exact).toBe(false);
    expect(decideCache({ ...base, dataClassification: "restricted" }).exact).toBe(false);
    expect(decideCache({ ...base, purpose: "implement fix" }).exact).toBe(false);
    expect(decideCache({ ...base, purpose: "implement fix", contextFingerprint: "sha" }).exact).toBe(true);
  });
  it("allows semantic reuse only for explanatory work when the agent opts in", () => {
    expect(decideCache({ ...base, cachePolicy: { semantic: true } }).semantic).toBe(true);
    expect(
      decideCache({
        ...base,
        purpose: "implement fix",
        contextFingerprint: "s",
        cachePolicy: { semantic: true },
      }).semantic,
    ).toBe(false);
    expect(decideCache(base).semantic).toBe(false);
    expect(categorise("review_diff")).toBe("review");
  });
});

const policy: RoutingPolicy = {
  id: "pol",
  name: "coding",
  workloadClass: "standard_coding",
  tiers: [
    { provider: "anthropic", model: "claude-sonnet-5-5" },
    { provider: "anthropic", model: "claude-opus-5-5" },
  ],
  fallbacks: [{ provider: "openai", model: "x" }],
  effectiveFrom: new Date(0),
};
const up = { isAvailable: () => true, isConfigured: () => true };

describe("routing", () => {
  it("routes by escalation tier from configuration", () => {
    expect(resolveRoute(base, [policy], up).target.model).toBe("claude-sonnet-5-5");
    expect(resolveRoute({ ...base, escalationLevel: 1 }, [policy], up).target.model).toBe("claude-opus-5-5");
    expect(() => resolveRoute({ ...base, escalationLevel: 2 }, [policy], up)).toThrow(/No tier/);
  });
  it("refuses deterministic work and unknown classes", () => {
    expect(() => resolveRoute({ ...base, workloadClass: "deterministic" }, [policy], up)).toThrow(ModelError);
    expect(() => resolveRoute({ ...base, workloadClass: "routine" }, [policy], up)).toThrow(
      /No routing policy/,
    );
  });
  it("falls back only where the policy allows, never for security work", () => {
    const anthropicDown = { isAvailable: (p: string) => p !== "anthropic", isConfigured: () => true };
    expect(resolveRoute(base, [policy], anthropicDown)).toMatchObject({
      isFallback: true,
      target: { provider: "openai" },
    });
    const sec = { ...policy, workloadClass: "security_sensitive" as const };
    expect(() =>
      resolveRoute({ ...base, workloadClass: "security_sensitive" }, [sec], anthropicDown),
    ).toThrow(/not available/);
  });
});

describe("pricing", () => {
  it("prices cache reads and writes separately and reports unknown models as null", () => {
    const p = new PricingTable(DEFAULT_PRICING);
    expect(
      p.cost("anthropic", "claude-opus-5-5", {
        inputTokens: 1_000_000,
        outputTokens: 100_000,
        cacheReadTokens: 1_000_000,
        cacheWriteTokens: 0,
      }),
    ).toBeCloseTo(4 + 2 + 0.2);
    expect(
      p.cost("openai", "unknown", {
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ).toBeNull();
  });
});

describe("resilience", () => {
  it("opens the circuit after repeated failures and half-opens later", () => {
    let now = 0;
    const b = new CircuitBreaker("x", { failureThreshold: 2, openMs: 100 }, () => now);
    b.failure();
    expect(b.state).toBe("closed");
    b.failure();
    expect(b.state).toBe("open");
    expect(b.canRequest()).toBe(false);
    now = 150;
    expect(b.state).toBe("half_open");
    b.begin();
    expect(b.canRequest()).toBe(false);
    b.success();
    expect(b.state).toBe("closed");
  });
  it("retries transient errors only", async () => {
    let n = 0;
    const r = await withRetry(
      async () => {
        n += 1;
        if (n < 3) throw new ModelError("rate_limited", "slow down");
        return "ok";
      },
      { maxAttempts: 5, baseMs: 1, maxMs: 2, sleep: async () => undefined },
    );
    expect(r).toEqual({ value: "ok", attempts: 3 });
    await expect(
      withRetry(
        async () => {
          throw new ModelError("invalid_request", "bad");
        },
        { maxAttempts: 5, baseMs: 1, maxMs: 2, sleep: async () => undefined },
      ),
    ).rejects.toMatchObject({ code: "invalid_request", attempts: 1 });
  });
});

describe("provider message mapping", () => {
  const conversation = [
    { role: "user" as const, content: "go" },
    {
      role: "assistant" as const,
      content: "",
      toolCalls: [
        { id: "a", name: "t1", arguments: { x: 1 } },
        { id: "b", name: "t2", arguments: {} },
      ],
    },
    { role: "tool" as const, toolCallId: "a", toolName: "t1", content: "one", isError: false },
    { role: "tool" as const, toolCallId: "b", toolName: "t2", content: "two", isError: true },
  ];
  it("groups parallel tool results into one Claude user turn", () => {
    const m = toAnthropicMessages(conversation);
    expect(m).toHaveLength(3);
    expect(m[2]).toMatchObject({
      role: "user",
      content: [{ tool_use_id: "a" }, { tool_use_id: "b", is_error: true }],
    });
  });
  it("maps tool calls to Responses API items", () => {
    const items = toOpenAIInput(conversation);
    expect(items.map((i) => ("type" in i ? i.type : i.role))).toEqual([
      "user",
      "function_call",
      "function_call",
      "function_call_output",
      "function_call_output",
    ]);
  });
});

describe("embeddings and cipher", () => {
  it("embeds deterministically with useful similarity", async () => {
    const e = new HashingEmbedder();
    const [a, b, c] = await e.embed([
      "how does user authentication work",
      "how does authentication work for users",
      "quarterly revenue forecast",
    ]);
    expect(a).toHaveLength(256);
    expect(cosine(a!, b!)).toBeGreaterThan(cosine(a!, c!));
  });
  it("encrypts cache values when a key is set", () => {
    const cipher = new ValueCipher(Buffer.alloc(32, 7).toString("base64"));
    const sealed = cipher.seal("secret code");
    expect(sealed).not.toContain("secret");
    expect(cipher.open(sealed)).toBe("secret code");
    expect(new ValueCipher(Buffer.alloc(32, 8).toString("base64")).open(sealed)).toBeNull();
  });
});
