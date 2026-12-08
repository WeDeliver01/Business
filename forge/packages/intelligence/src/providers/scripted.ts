import type {
  ModelToolCall,
  NormalizedModelRequest,
  ProviderCapabilities,
  ProviderHealth,
} from "@forge/contracts";
import type { AdapterRequest, AdapterResponse, ModelProviderAdapter } from "./types.js";

export type ScriptStep =
  | { text?: string; toolCalls?: Array<Omit<ModelToolCall, "id"> & { id?: string }>; structured?: unknown }
  | Error;

export type Script = (
  req: NormalizedModelRequest,
  model: string,
  callIndex: number,
) => ScriptStep | Promise<ScriptStep>;

function approxTokens(s: string): number {
  return Math.ceil(s.length / 4);
}

/**
 * A deterministic provider for local development, demos and tests. It never calls a network and is
 * labelled "scripted" everywhere it appears, so its output is never mistaken for a real model's.
 */
export class ScriptedAdapter implements ModelProviderAdapter {
  readonly provider: string;
  calls: Array<{ model: string; request: NormalizedModelRequest }> = [];
  private healthy = true;

  constructor(
    private script: Script,
    opts: { provider?: string } = {},
  ) {
    this.provider = opts.provider ?? "scripted";
  }

  setScript(script: Script): void {
    this.script = script;
  }

  setHealthy(healthy: boolean): void {
    this.healthy = healthy;
  }

  getCapabilities(): ProviderCapabilities {
    return {
      provider: this.provider,
      toolUse: true,
      structuredOutput: true,
      promptCaching: false,
      streaming: false,
      embeddings: false,
    };
  }

  async healthCheck(): Promise<ProviderHealth> {
    return { provider: this.provider, healthy: this.healthy, circuit: "closed" };
  }

  async generate({ model, request }: AdapterRequest): Promise<AdapterResponse> {
    const index = this.calls.length;
    this.calls.push({ model, request });
    const step = await this.script(request, model, index);
    if (step instanceof Error) throw step;
    const toolCalls = (step.toolCalls ?? []).map((c, i) => ({
      id: c.id ?? `call_${index}_${i}`,
      name: c.name,
      arguments: c.arguments,
    }));
    const prompt =
      request.systemInstructions + (request.stableContext ?? "") + JSON.stringify(request.messages);
    const text = step.text ?? (step.structured !== undefined ? JSON.stringify(step.structured) : "");
    return {
      model,
      text,
      toolCalls,
      structured: step.structured,
      stopReason: toolCalls.length ? "tool_use" : "end_turn",
      usage: {
        inputTokens: approxTokens(prompt),
        outputTokens: approxTokens(text + JSON.stringify(toolCalls)),
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    };
  }
}
