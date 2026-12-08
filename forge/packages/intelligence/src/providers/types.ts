import type {
  ModelToolCall,
  ModelUsage,
  NormalizedModelRequest,
  ProviderCapabilities,
  ProviderHealth,
  StopReason,
} from "@forge/contracts";

export interface RouteOptions {
  /** Provider-specific reasoning effort, e.g. Claude output_config.effort or OpenAI reasoning.effort. */
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
}

export interface AdapterRequest {
  model: string;
  request: NormalizedModelRequest;
  options: RouteOptions;
  signal?: AbortSignal;
}

export interface AdapterResponse {
  model: string;
  text: string;
  toolCalls: ModelToolCall[];
  structured?: unknown;
  stopReason: StopReason;
  usage: ModelUsage;
  /** Provider's request id, for support cases. */
  providerRequestId?: string;
}

/** The only interface the gateway knows. Provider SDKs stay behind it. */
export interface ModelProviderAdapter {
  readonly provider: string;
  generate(req: AdapterRequest): Promise<AdapterResponse>;
  getCapabilities(): ProviderCapabilities;
  healthCheck(): Promise<ProviderHealth>;
}
