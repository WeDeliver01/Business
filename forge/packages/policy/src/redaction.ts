/** Patterns for credentials that must never reach a model provider, a log or long-term memory. */
const SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "private_key", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { name: "anthropic_key", re: /sk-ant-[A-Za-z0-9_-]{20,}/g },
  { name: "openai_key", re: /sk-(?:proj-)?[A-Za-z0-9_-]{20,}/g },
  { name: "github_token", re: /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g },
  { name: "aws_access_key", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "slack_token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { name: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { name: "bearer", re: /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{20,}=*/g },
  {
    name: "assignment",
    re: /\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY)[A-Z0-9_]*)\s*[:=]\s*["']?([^\s"']{6,})/g,
  },
  {
    name: "connection_string",
    re: /\b(postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/]+:[^@\s]+@/g,
  },
];

export interface RedactionResult {
  text: string;
  redactions: Array<{ name: string; count: number }>;
}

export function redactSecrets(input: string): RedactionResult {
  let text = input;
  const counts = new Map<string, number>();
  for (const { name, re } of SECRET_PATTERNS) {
    text = text.replace(re, (match: string, ...groups: unknown[]) => {
      counts.set(name, (counts.get(name) ?? 0) + 1);
      if (name === "assignment") return `${String(groups[0])}=[REDACTED]`;
      if (name === "connection_string") return `${String(groups[0])}://[REDACTED]@`;
      return `[REDACTED:${name}]`;
    });
  }
  return { text, redactions: [...counts].map(([name, count]) => ({ name, count })) };
}

export function containsSecret(input: string): boolean {
  return redactSecrets(input).redactions.length > 0;
}
