import { z } from "zod";

const bool = z
  .string()
  .optional()
  .transform((v) => v === "1" || v === "true");

export const PlatformConfig = z.object({
  DATABASE_URL: z.string().default("postgres://forge_app:forge-app-dev@localhost:5432/forge"),
  REDIS_URL: z.string().default("redis://localhost:6379"),
  TEMPORAL_ADDRESS: z.string().default("localhost:7233"),
  TEMPORAL_NAMESPACE: z.string().default("default"),
  SANDBOX_URL: z.string().optional(),
  SANDBOX_SECRET: z.string().optional(),
  /** Development only: run sandboxes in-process without container isolation. */
  FORGE_ALLOW_PROCESS_SANDBOX: bool,
  FORGE_SANDBOX_ROOT: z.string().default("/tmp/forge-sandboxes"),
  ANTHROPIC_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_EMBEDDING_MODEL: z.string().default("text-embedding-3-small"),
  FORGE_CACHE_KEY: z.string().optional(),
  FORGE_PROVIDER_CLEARANCE: z.string().default("anthropic:confidential,openai:internal,scripted:restricted"),
  GITHUB_TOKEN: z.string().optional(),
  GITHUB_APP_ID: z.string().optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().optional(),
  GITHUB_APP_INSTALLATION_ID: z.string().optional(),
});
export type PlatformConfig = z.infer<typeof PlatformConfig>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): PlatformConfig {
  return PlatformConfig.parse(env);
}

/** Which providers have keys. With none, FORGE runs on the labelled scripted provider. */
export function providerMode(c: PlatformConfig): "live" | "scripted" {
  return c.ANTHROPIC_API_KEY || c.OPENAI_API_KEY ? "live" : "scripted";
}
