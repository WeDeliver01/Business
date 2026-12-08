import { pino, type Logger } from "pino";

/** Structured JSON logs. Auth headers, tokens and prompt bodies are removed before they are written. */
export function createLogger(service: string, level = process.env.LOG_LEVEL ?? "info"): Logger {
  return pino({
    name: service,
    level,
    base: { service },
    timestamp: pino.stdTimeFunctions.isoTime,
    redact: {
      paths: [
        "req.headers.authorization",
        "req.headers.cookie",
        "headers.authorization",
        "*.apiKey",
        "*.token",
        "*.password",
        "*.secret",
        "prompt",
        "*.prompt",
        "systemInstructions",
        "*.systemInstructions",
      ],
      censor: "[REDACTED]",
    },
  });
}

export type { Logger };
