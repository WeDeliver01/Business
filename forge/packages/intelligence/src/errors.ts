export type ModelErrorCode =
  | "rate_limited"
  | "provider_unavailable"
  | "timeout"
  | "network"
  | "invalid_request"
  | "auth"
  | "refusal"
  | "invalid_output"
  | "budget_exceeded"
  | "policy_denied"
  | "no_route"
  | "escalation_exhausted"
  | "circuit_open";

const RETRYABLE: ReadonlySet<ModelErrorCode> = new Set([
  "rate_limited",
  "provider_unavailable",
  "timeout",
  "network",
]);

/** Normalised provider error. Retryable errors are transient; the rest need a different request or a human. */
export class ModelError extends Error {
  readonly retryable: boolean;
  constructor(
    readonly code: ModelErrorCode,
    message: string,
    readonly provider?: string,
    readonly detail?: Record<string, unknown>,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = "ModelError";
    this.retryable = RETRYABLE.has(code);
  }
}

export class BudgetExceededError extends ModelError {
  constructor(
    readonly scope: "task" | "workflow" | "project" | "tenant",
    readonly limitUsd: number,
    readonly committedUsd: number,
    readonly requestedUsd: number,
  ) {
    super(
      "budget_exceeded",
      `The ${scope} budget of $${limitUsd.toFixed(2)} would be exceeded ($${committedUsd.toFixed(4)} committed, $${requestedUsd.toFixed(4)} requested)`,
      undefined,
      { scope, limitUsd, committedUsd, requestedUsd },
    );
  }
}
