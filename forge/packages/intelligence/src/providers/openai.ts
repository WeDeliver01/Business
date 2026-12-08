import OpenAI from "openai";
import type { ModelMessage, ProviderCapabilities, ProviderHealth, StopReason } from "@forge/contracts";
import { ModelError } from "../errors.js";
import { safeJson } from "./anthropic.js";
import type { AdapterRequest, AdapterResponse, ModelProviderAdapter } from "./types.js";

type InputItem = OpenAI.Responses.ResponseInputItem;

export function toOpenAIInput(messages: ModelMessage[]): InputItem[] {
  const items: InputItem[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      items.push({ role: "user", content: m.content });
    } else if (m.role === "assistant") {
      if (m.content) items.push({ role: "assistant", content: m.content });
      for (const call of (m.toolCalls ?? []) as Array<{ id: string; name: string; arguments: unknown }>) {
        items.push({
          type: "function_call",
          call_id: call.id,
          name: call.name,
          arguments: JSON.stringify(call.arguments ?? {}),
        });
      }
    } else {
      items.push({
        type: "function_call_output",
        call_id: m.toolCallId,
        output: m.isError ? `ERROR: ${m.content}` : m.content,
      });
    }
  }
  return items;
}

export function mapOpenAIError(err: unknown): ModelError {
  if (err instanceof ModelError) return err;
  if (err instanceof OpenAI.RateLimitError) return new ModelError("rate_limited", err.message, "openai");
  if (err instanceof OpenAI.AuthenticationError || err instanceof OpenAI.PermissionDeniedError) {
    return new ModelError("auth", err.message, "openai");
  }
  if (
    err instanceof OpenAI.BadRequestError ||
    err instanceof OpenAI.NotFoundError ||
    err instanceof OpenAI.UnprocessableEntityError
  ) {
    return new ModelError("invalid_request", err.message, "openai");
  }
  if (err instanceof OpenAI.APIConnectionTimeoutError)
    return new ModelError("timeout", err.message, "openai");
  if (err instanceof OpenAI.APIConnectionError) return new ModelError("network", err.message, "openai");
  if (err instanceof OpenAI.APIError)
    return new ModelError("provider_unavailable", err.message, "openai", { status: err.status });
  return new ModelError("provider_unavailable", (err as Error)?.message ?? String(err), "openai");
}

/**
 * OpenAI through the Responses API. OpenAI caches long prompt prefixes automatically; a stable
 * prompt_cache_key per agent version and project keeps those requests on the same cache.
 */
export class OpenAIAdapter implements ModelProviderAdapter {
  readonly provider = "openai";
  readonly client: OpenAI;

  constructor(opts: { apiKey?: string; baseURL?: string; client?: OpenAI } = {}) {
    this.client = opts.client ?? new OpenAI({ apiKey: opts.apiKey, baseURL: opts.baseURL, maxRetries: 0 });
  }

  getCapabilities(): ProviderCapabilities {
    return {
      provider: this.provider,
      toolUse: true,
      structuredOutput: true,
      promptCaching: true,
      streaming: true,
      embeddings: true,
    };
  }

  async healthCheck(): Promise<ProviderHealth> {
    try {
      await this.client.models.list();
      return { provider: this.provider, healthy: true, circuit: "closed" };
    } catch (err) {
      return { provider: this.provider, healthy: false, circuit: "closed", detail: mapOpenAIError(err).code };
    }
  }

  async generate({ model, request, options, signal }: AdapterRequest): Promise<AdapterResponse> {
    const instructions = request.stableContext
      ? `${request.systemInstructions}\n\n${request.stableContext}`
      : request.systemInstructions;
    const params: OpenAI.Responses.ResponseCreateParamsNonStreaming = {
      model,
      instructions,
      input: toOpenAIInput(request.messages),
      max_output_tokens: request.maxOutputTokens,
      store: false,
      prompt_cache_key: `${request.tenantId}:${request.projectId}:${request.agentId ?? "none"}:${request.agentVersion ?? 0}`,
    };
    if (request.tools?.length) {
      params.tools = request.tools.map((t) => ({
        type: "function" as const,
        name: t.name,
        description: t.description,
        parameters: t.inputSchema,
        strict: false,
      }));
    }
    if (request.responseSchema && !request.tools?.length) {
      params.text = {
        format: {
          type: "json_schema",
          name: request.responseSchema.name,
          schema: request.responseSchema.schema,
          strict: false,
        },
      };
    }
    if (options.effort) {
      const effort = options.effort === "xhigh" || options.effort === "max" ? "high" : options.effort;
      params.reasoning = { effort };
    }
    let res: OpenAI.Responses.Response;
    try {
      res = await this.client.responses.create(params, { signal, timeout: request.timeoutMs });
    } catch (err) {
      throw mapOpenAIError(err);
    }
    let text = "";
    const toolCalls: AdapterResponse["toolCalls"] = [];
    let refused = false;
    for (const item of res.output) {
      if (item.type === "message") {
        for (const c of item.content) {
          if (c.type === "output_text") text += c.text;
          else if (c.type === "refusal") refused = true;
        }
      } else if (item.type === "function_call") {
        toolCalls.push({ id: item.call_id, name: item.name, arguments: safeJson(item.arguments) ?? {} });
      }
    }
    const cached = res.usage?.input_tokens_details?.cached_tokens ?? 0;
    let stopReason: StopReason = toolCalls.length ? "tool_use" : "end_turn";
    if (refused) stopReason = "refusal";
    else if (res.status === "incomplete" && res.incomplete_details?.reason === "max_output_tokens")
      stopReason = "max_tokens";
    return {
      model: res.model,
      text,
      toolCalls,
      structured: request.responseSchema && !request.tools?.length ? safeJson(text) : undefined,
      stopReason,
      usage: {
        // Normalised: inputTokens excludes cached tokens, matching how prices are applied.
        inputTokens: Math.max(0, (res.usage?.input_tokens ?? 0) - cached),
        outputTokens: res.usage?.output_tokens ?? 0,
        cacheReadTokens: cached,
        cacheWriteTokens: 0,
      },
      providerRequestId: res.id,
    };
  }
}
