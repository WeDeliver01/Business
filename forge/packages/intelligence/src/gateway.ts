import type { Redis } from "ioredis";
import {
  CLASSIFICATION_RANK,
  newId,
  type Actor,
  type DataClassification,
  type ModelMessage,
  type NormalizedModelRequest,
  type NormalizedModelResponse,
  type ProviderHealth,
} from "@forge/contracts";
import { redactSecrets } from "@forge/policy";
import { decideCache } from "./cache/eligibility.js";
import { ExactCache, ValueCipher, type CachedResponse } from "./cache/exact.js";
import { exactCacheKey, lockKey, semanticScopeKey } from "./cache/keys.js";
import { SingleFlight } from "./cache/single-flight.js";
import type { Embedder } from "./embeddings.js";
import { BudgetExceededError, ModelError } from "./errors.js";
import { PricingTable, estimateTokens } from "./pricing.js";
import type { ModelProviderAdapter } from "./providers/types.js";
import { CircuitBreaker, Semaphore, withRetry } from "./resilience.js";
import { resolveRoute, type ResolvedRoute } from "./router.js";
import type { GatewayStore } from "./store.js";

export interface GatewayOptions {
  adapters: ModelProviderAdapter[];
  store: GatewayStore;
  redis: Redis | null;
  embedder?: Embedder;
  cacheKeyBase64?: string;
  /** Highest data classification each provider may receive. Unlisted providers get "internal". */
  providerClearance?: Record<string, DataClassification>;
  maxAttempts?: number;
  concurrencyPerProvider?: number;
  circuit?: { failureThreshold: number; openMs: number };
  retrySleep?: (ms: number) => Promise<void>;
  onEvent?: (event: {
    type: "budget_warning" | "redaction" | "fallback";
    data: Record<string, unknown>;
  }) => void;
}

export interface GenerateOptions {
  /** Validates structured output. A failure is an invalid_output error, never a silent pass. */
  validate?: (output: {
    text: string;
    structured?: unknown;
    toolCalls: NormalizedModelResponse["toolCalls"];
  }) => string | null;
  signal?: AbortSignal;
}

function redactMessages(messages: ModelMessage[]): { messages: ModelMessage[]; count: number } {
  let count = 0;
  const out = messages.map((m) => {
    const r = redactSecrets(m.content);
    count += r.redactions.reduce((s, x) => s + x.count, 0);
    return { ...m, content: r.text } as ModelMessage;
  });
  return { messages: out, count };
}

/**
 * The only route to a model. In order: redact, check data clearance, route from configuration,
 * look in the exact then semantic cache, coalesce identical in-flight calls, reserve budget, call
 * the provider with retries behind a circuit breaker, validate, settle cost, record, cache.
 */
export class IntelligenceGateway {
  private readonly adapters: Map<string, ModelProviderAdapter>;
  private readonly breakers = new Map<string, CircuitBreaker>();
  private readonly semaphores = new Map<string, Semaphore>();
  private readonly exact: ExactCache | null;
  private readonly singleFlight: SingleFlight;

  constructor(private readonly opts: GatewayOptions) {
    this.adapters = new Map(opts.adapters.map((a) => [a.provider, a]));
    for (const a of opts.adapters) {
      this.breakers.set(a.provider, new CircuitBreaker(a.provider, opts.circuit));
      this.semaphores.set(a.provider, new Semaphore(opts.concurrencyPerProvider ?? 8));
    }
    this.exact = opts.redis ? new ExactCache(opts.redis, new ValueCipher(opts.cacheKeyBase64)) : null;
    this.singleFlight = new SingleFlight(opts.redis);
  }

  get providers(): string[] {
    return [...this.adapters.keys()];
  }

  async health(): Promise<ProviderHealth[]> {
    return Promise.all(
      [...this.adapters.values()].map(async (a) => {
        const h = await a.healthCheck();
        return { ...h, circuit: this.breakers.get(a.provider)!.state };
      }),
    );
  }

  circuitStates(): Record<string, string> {
    return Object.fromEntries([...this.breakers].map(([p, b]) => [p, b.state]));
  }

  async generate(
    input: NormalizedModelRequest,
    gopts: GenerateOptions = {},
  ): Promise<NormalizedModelResponse> {
    const started = Date.now();
    const actor: Actor = input.agentId
      ? { type: "agent", id: input.agentId }
      : { type: "service", id: "intelligence-gateway" };

    // 1. Minimise what leaves the platform.
    const sys = redactSecrets(input.systemInstructions);
    const ctx = input.stableContext ? redactSecrets(input.stableContext) : null;
    const msgs = redactMessages(input.messages);
    const redactions = sys.redactions.length + (ctx?.redactions.length ?? 0) + msgs.count;
    if (redactions > 0)
      this.opts.onEvent?.({ type: "redaction", data: { requestId: input.requestId, redactions } });
    const req: NormalizedModelRequest = {
      ...input,
      systemInstructions: sys.text,
      stableContext: ctx?.text,
      messages: msgs.messages,
    };

    // 2. Route from configuration, respecting provider availability and data clearance.
    const policies = await this.opts.store.routingPolicies(req.tenantId);
    const route = resolveRoute(req, policies, {
      isConfigured: (p) => this.adapters.has(p),
      isAvailable: (p) => this.breakers.get(p)?.canRequest() ?? false,
    });
    if (route.isFallback)
      this.opts.onEvent?.({ type: "fallback", data: { requestId: req.requestId, routeId: route.routeId } });
    const clearance = this.opts.providerClearance?.[route.target.provider] ?? "internal";
    if (CLASSIFICATION_RANK[req.dataClassification] > CLASSIFICATION_RANK[clearance]) {
      throw new ModelError(
        "policy_denied",
        `${req.dataClassification} data may not be sent to ${route.target.provider} (cleared for ${clearance})`,
        route.target.provider,
      );
    }

    const pricing = new PricingTable(await this.opts.store.currentPricing());
    const { provider, model } = route.target;
    const promptText =
      req.systemInstructions +
      (req.stableContext ?? "") +
      JSON.stringify(req.messages) +
      JSON.stringify(req.tools ?? []);
    const inputEstimate = estimateTokens(promptText);
    const estimate = pricing.estimate(provider, model, inputEstimate, req.maxOutputTokens);
    if (
      route.target.maxCostPerCallUsd !== undefined &&
      estimate !== null &&
      estimate > route.target.maxCostPerCallUsd
    ) {
      throw new ModelError(
        "policy_denied",
        `Estimated $${estimate.toFixed(4)} exceeds the route's per-call ceiling`,
        provider,
      );
    }

    // 3. Cache lookups.
    const decision = decideCache(req);
    const key = exactCacheKey(req, provider, model);
    if (decision.exact && this.exact) {
      const hit = await this.exact.get(key);
      if (hit) return this.fromCache(req, route, hit, "exact", started, pricing, estimate, actor);
    }
    let queryEmbedding: number[] | null = null;
    const scopeKey = semanticScopeKey(req, provider, model);
    const threshold = req.cachePolicy?.semanticThreshold ?? 0.95;
    const lastUser = [...req.messages].reverse().find((m) => m.role === "user")?.content ?? "";
    if (decision.semantic && this.opts.embedder && lastUser) {
      queryEmbedding = (await this.opts.embedder.embed([lastUser]))[0] ?? null;
      const hit = await this.opts.store.semanticLookup(
        req.tenantId,
        req.projectId,
        scopeKey,
        queryEmbedding!,
        threshold,
      );
      if (hit) {
        const cached = hit.response as unknown as CachedResponse;
        return this.fromCache(
          req,
          route,
          cached,
          "semantic",
          started,
          pricing,
          estimate,
          actor,
          hit.similarity,
          hit.createdAt,
        );
      }
    }

    // 4. One call per distinct request across agents and workers.
    const flight = await this.singleFlight.run<NormalizedModelResponse | CachedResponse>(
      key,
      lockKey(req.tenantId, req.projectId, key),
      async () => (decision.exact && this.exact ? this.exact.get(key) : null),
      () => this.callProvider(req, route, pricing, estimate, gopts, key, decision, actor, started),
    );
    if (flight.shared && "storedAt" in (flight.value as object)) {
      return this.fromCache(
        req,
        route,
        flight.value as CachedResponse,
        "exact",
        started,
        pricing,
        estimate,
        actor,
      );
    }
    const response = flight.value as unknown as NormalizedModelResponse;

    if (decision.semantic && this.opts.embedder && lastUser && response.stopReason === "end_turn") {
      queryEmbedding ??= (await this.opts.embedder.embed([lastUser]))[0]!;
      await this.opts.store.semanticStore({
        tenantId: req.tenantId,
        projectId: req.projectId,
        scopeKey,
        purpose: req.purpose,
        queryText: lastUser,
        embedding: queryEmbedding,
        response: this.toCached(response) as unknown as Record<string, unknown>,
        sourceRequestId: response.requestId,
        ttlSeconds: decision.ttlSeconds,
      });
    }
    return response;
  }

  /** Drops every cached response for a project, for example after a large change to its code. */
  async invalidateProject(
    tenantId: string,
    projectId: string,
    reason: string,
  ): Promise<{ exact: number; semantic: number }> {
    const exact = this.exact ? await this.exact.invalidateProject(tenantId, projectId) : 0;
    const semantic = await this.opts.store.invalidateSemantic(tenantId, projectId, reason);
    return { exact, semantic };
  }

  /** Routing policy edits take effect on the next request in this process. */
  routingChanged(tenantId: string): void {
    this.opts.store.invalidatePolicies(tenantId);
  }

  /** Called by the runtime once a response passed (or failed) downstream checks. */
  async reportValidation(tenantId: string, requestId: string, valid: boolean): Promise<void> {
    await this.opts.store.markValidated(tenantId, requestId, valid);
  }

  private toCached(r: NormalizedModelResponse): CachedResponse {
    return {
      storedAt: Date.now(),
      provider: r.provider,
      model: r.model,
      text: r.text,
      toolCalls: r.toolCalls,
      structured: r.structured,
      stopReason: r.stopReason,
      usage: r.usage,
      sourceRequestId: r.requestId,
      costUsd: r.costUsd,
    };
  }

  private async callProvider(
    req: NormalizedModelRequest,
    route: ResolvedRoute,
    pricing: PricingTable,
    estimate: number | null,
    gopts: GenerateOptions,
    key: string,
    decision: ReturnType<typeof decideCache>,
    actor: Actor,
    started: number,
  ): Promise<NormalizedModelResponse> {
    const { provider, model } = route.target;
    const adapter = this.adapters.get(provider)!;
    const breaker = this.breakers.get(provider)!;
    const scope = {
      tenantId: req.tenantId,
      projectId: req.projectId,
      workflowId: req.workflowId,
      taskId: req.taskId,
      agentId: req.agentId,
    };
    const requestId = req.requestId || newId();
    const baseRecord = {
      id: requestId,
      tenantId: req.tenantId,
      projectId: req.projectId,
      workflowId: req.workflowId,
      taskId: req.taskId,
      agentId: req.agentId,
      agentVersion: req.agentVersion,
      promptVersion: req.promptVersion,
      purpose: req.purpose,
      workloadClass: req.workloadClass,
      provider,
      model,
      routeId: route.routeId,
      escalationLevel: req.escalationLevel ?? 0,
      cacheHit: false,
      pricingVersion: pricing.version,
      estimatedCostUsd: estimate,
      savedUsd: 0,
    };

    try {
      const r = await this.opts.store.reserve(scope, requestId, estimate ?? 0);
      for (const w of r.warnings)
        this.opts.onEvent?.({
          type: "budget_warning",
          data: { ...w, projectId: req.projectId, taskId: req.taskId },
        });
    } catch (err) {
      if (err instanceof BudgetExceededError) await this.opts.store.recordBudgetExceeded(scope, err, actor);
      throw err;
    }

    let attempts = 0;
    try {
      const { value: res, attempts: n } = await withRetry(
        async (attempt) => {
          attempts = attempt;
          if (!breaker.canRequest())
            throw new ModelError("circuit_open", `Circuit open for ${provider}`, provider);
          breaker.begin();
          const release = await this.semaphores.get(provider)!.acquire();
          try {
            const out = await adapter.generate({
              model,
              request: req,
              options: route.target.options ?? {},
              signal: gopts.signal,
            });
            breaker.success();
            return out;
          } catch (err) {
            const e =
              err instanceof ModelError
                ? err
                : new ModelError("provider_unavailable", String((err as Error)?.message ?? err), provider);
            if (e.retryable) breaker.failure();
            throw e;
          } finally {
            release();
          }
        },
        { maxAttempts: this.opts.maxAttempts ?? 3, baseMs: 500, maxMs: 8000, sleep: this.opts.retrySleep },
      );
      attempts = n;
      const costUsd = pricing.cost(provider, model, res.usage);
      if (res.stopReason === "refusal") {
        await this.opts.store.settle(scope, requestId, costUsd, requestId);
        await this.opts.store.recordRequest(
          {
            ...baseRecord,
            status: "failed",
            errorCode: "refusal",
            ...res.usage,
            costUsd,
            latencyMs: Date.now() - started,
            attempts,
          },
          actor,
        );
        throw new ModelError("refusal", "The provider declined the request", provider);
      }
      const problem =
        gopts.validate?.({ text: res.text, structured: res.structured, toolCalls: res.toolCalls }) ?? null;
      await this.opts.store.settle(scope, requestId, costUsd, requestId);
      await this.opts.store.recordRequest(
        {
          ...baseRecord,
          status: problem ? "failed" : "completed",
          errorCode: problem ? "invalid_output" : undefined,
          ...res.usage,
          costUsd,
          latencyMs: Date.now() - started,
          attempts,
        },
        actor,
      );
      if (problem) throw new ModelError("invalid_output", problem, provider, { requestId });
      const response: NormalizedModelResponse = {
        requestId,
        provider,
        model: res.model || model,
        text: res.text,
        toolCalls: res.toolCalls,
        structured: res.structured,
        stopReason: res.stopReason,
        usage: res.usage,
        costUsd,
        pricingVersion: pricing.version,
        latencyMs: Date.now() - started,
        cache: { hit: false },
        routeId: route.routeId,
        attempts,
      };
      if (decision.exact && this.exact && res.stopReason !== "max_tokens") {
        await this.exact.set(key, this.toCached(response), decision.ttlSeconds);
      }
      return response;
    } catch (err) {
      const e =
        err instanceof ModelError
          ? err
          : new ModelError("provider_unavailable", String((err as Error)?.message ?? err), provider);
      if (e.code !== "invalid_output" && e.code !== "refusal") {
        await this.opts.store.release(req.tenantId, requestId);
        await this.opts.store.recordRequest(
          {
            ...baseRecord,
            status: "failed",
            errorCode: e.code,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            costUsd: 0,
            latencyMs: Date.now() - started,
            attempts: (e as ModelError & { attempts?: number }).attempts ?? attempts,
          },
          actor,
        );
      }
      throw e;
    }
  }

  private async fromCache(
    req: NormalizedModelRequest,
    route: ResolvedRoute,
    hit: CachedResponse,
    type: "exact" | "semantic",
    started: number,
    pricing: PricingTable,
    estimate: number | null,
    actor: Actor,
    similarity?: number,
    createdAt?: Date,
  ): Promise<NormalizedModelResponse> {
    const requestId = req.requestId || newId();
    const saved = hit.costUsd ?? pricing.cost(hit.provider, hit.model, hit.usage) ?? 0;
    await this.opts.store.recordRequest(
      {
        id: requestId,
        tenantId: req.tenantId,
        projectId: req.projectId,
        workflowId: req.workflowId,
        taskId: req.taskId,
        agentId: req.agentId,
        agentVersion: req.agentVersion,
        promptVersion: req.promptVersion,
        purpose: req.purpose,
        workloadClass: req.workloadClass,
        provider: hit.provider,
        model: hit.model,
        routeId: route.routeId,
        escalationLevel: req.escalationLevel ?? 0,
        status: "completed",
        cacheHit: true,
        cacheType: type,
        similarity,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0,
        estimatedCostUsd: estimate,
        savedUsd: saved,
        pricingVersion: pricing.version,
        latencyMs: Date.now() - started,
        attempts: 0,
      },
      actor,
    );
    const ageMs = Date.now() - (createdAt?.getTime() ?? hit.storedAt);
    return {
      requestId,
      provider: hit.provider,
      model: hit.model,
      text: hit.text,
      toolCalls: hit.toolCalls,
      structured: hit.structured,
      stopReason: hit.stopReason as NormalizedModelResponse["stopReason"],
      usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costUsd: 0,
      pricingVersion: pricing.version,
      latencyMs: Date.now() - started,
      cache: { hit: true, type, similarity, ageSeconds: Math.round(ageMs / 1000) },
      routeId: route.routeId,
      attempts: 0,
    };
  }
}
