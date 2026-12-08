import Anthropic from "@anthropic-ai/sdk";
import type { ModelMessage, ProviderCapabilities, ProviderHealth, StopReason } from "@forge/contracts";
import { ModelError } from "../errors.js";
import type { AdapterRequest, AdapterResponse, ModelProviderAdapter } from "./types.js";

type MessageParam = Anthropic.MessageParam;
type ContentBlockParam = Anthropic.ContentBlockParam;

/** Groups consecutive tool results into one user turn, as the Messages API expects. */
export function toAnthropicMessages(messages: ModelMessage[]): MessageParam[] {
  const out: MessageParam[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.content });
    } else if (m.role === "assistant") {
      const blocks: ContentBlockParam[] = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const call of (m.toolCalls ?? []) as Array<{ id: string; name: string; arguments: unknown }>) {
        blocks.push({
          type: "tool_use",
          id: call.id,
          name: call.name,
          input: (call.arguments ?? {}) as Record<string, unknown>,
        });
      }
      out.push({ role: "assistant", content: blocks.length ? blocks : [{ type: "text", text: "" }] });
    } else {
      const block: Anthropic.ToolResultBlockParam = {
        type: "tool_result",
        tool_use_id: m.toolCallId,
        content: m.content,
        is_error: m.isError,
      };
      const last = out[out.length - 1];
      if (
        last &&
        last.role === "user" &&
        Array.isArray(last.content) &&
        last.content.every((b) => b.type === "tool_result")
      ) {
        (last.content as ContentBlockParam[]).push(block);
      } else {
        out.push({ role: "user", content: [block] });
      }
    }
  }
  return out;
}

function mapStop(reason: string | null): StopReason {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "end_turn";
    case "tool_use":
      return "tool_use";
    case "max_tokens":
      return "max_tokens";
    case "refusal":
      return "refusal";
    default:
      return "other";
  }
}

export function mapAnthropicError(err: unknown): ModelError {
  if (err instanceof ModelError) return err;
  if (err instanceof Anthropic.RateLimitError) {
    const ra = Number(err.headers?.get?.("retry-after"));
    return new ModelError(
      "rate_limited",
      err.message,
      "anthropic",
      undefined,
      Number.isFinite(ra) ? ra * 1000 : undefined,
    );
  }
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new ModelError("auth", err.message, "anthropic");
  }
  if (
    err instanceof Anthropic.BadRequestError ||
    err instanceof Anthropic.NotFoundError ||
    err instanceof Anthropic.UnprocessableEntityError
  ) {
    return new ModelError("invalid_request", err.message, "anthropic");
  }
  if (err instanceof Anthropic.APIConnectionTimeoutError)
    return new ModelError("timeout", err.message, "anthropic");
  if (err instanceof Anthropic.APIConnectionError) return new ModelError("network", err.message, "anthropic");
  if (err instanceof Anthropic.APIError) {
    return new ModelError("provider_unavailable", err.message, "anthropic", { status: err.status });
  }
  return new ModelError("provider_unavailable", (err as Error)?.message ?? String(err), "anthropic");
}

/**
 * Claude through the Messages API. Stable instructions and project context are sent as separate
 * system blocks with cache breakpoints, so repeated agent calls reuse the provider's prompt cache.
 */
export class AnthropicAdapter implements ModelProviderAdapter {
  readonly provider = "anthropic";
  private readonly client: Anthropic;

  constructor(opts: { apiKey?: string; baseURL?: string; client?: Anthropic } = {}) {
    // Retries are the gateway's job, so attempts, backoff and circuit state are counted in one place.
    this.client =
      opts.client ??
      new Anthropic({ apiKey: opts.apiKey, baseURL: opts.baseURL, maxRetries: 0, timeout: 10 * 60 * 1000 });
  }

  getCapabilities(): ProviderCapabilities {
    return {
      provider: this.provider,
      toolUse: true,
      structuredOutput: true,
      promptCaching: true,
      streaming: true,
      embeddings: false,
    };
  }

  async healthCheck(): Promise<ProviderHealth> {
    try {
      await this.client.models.list({ limit: 1 });
      return { provider: this.provider, healthy: true, circuit: "closed" };
    } catch (err) {
      return {
        provider: this.provider,
        healthy: false,
        circuit: "closed",
        detail: mapAnthropicError(err).code,
      };
    }
  }

  async generate({ model, request, options, signal }: AdapterRequest): Promise<AdapterResponse> {
    const system: Anthropic.TextBlockParam[] = [
      { type: "text", text: request.systemInstructions, cache_control: { type: "ephemeral" } },
    ];
    if (request.stableContext) {
      system.push({ type: "text", text: request.stableContext, cache_control: { type: "ephemeral" } });
    }
    const params: Anthropic.MessageCreateParamsNonStreaming = {
      model,
      max_tokens: request.maxOutputTokens,
      system,
      messages: toAnthropicMessages(request.messages),
    };
    if (request.tools?.length) {
      params.tools = request.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
      }));
    }
    const outputConfig: Record<string, unknown> = {};
    if (options.effort) outputConfig.effort = options.effort;
    if (request.responseSchema && !request.tools?.length) {
      outputConfig.format = { type: "json_schema", schema: request.responseSchema.schema };
    }
    if (Object.keys(outputConfig).length) {
      (params as unknown as { output_config: Record<string, unknown> }).output_config = outputConfig;
    }
    let msg: Anthropic.Message;
    try {
      msg = await this.client.messages.create(params, { signal, timeout: request.timeoutMs });
    } catch (err) {
      throw mapAnthropicError(err);
    }
    let text = "";
    const toolCalls: AdapterResponse["toolCalls"] = [];
    for (const block of msg.content) {
      if (block.type === "text") text += block.text;
      else if (block.type === "tool_use")
        toolCalls.push({ id: block.id, name: block.name, arguments: block.input });
    }
    const usage = msg.usage;
    return {
      model: msg.model,
      text,
      toolCalls,
      structured: request.responseSchema && !request.tools?.length ? safeJson(text) : undefined,
      stopReason: mapStop(msg.stop_reason),
      usage: {
        inputTokens: usage.input_tokens,
        outputTokens: usage.output_tokens,
        cacheReadTokens: usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
      },
      providerRequestId: msg.id,
    };
  }
}

export function safeJson(text: string): unknown {
  const trimmed = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}
