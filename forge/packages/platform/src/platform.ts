import { mkdirSync } from "node:fs";
import { Redis } from "ioredis";
import OpenAI from "openai";
import type { DataClassification } from "@forge/contracts";
import { createDb, type DbHandle } from "@forge/database";
import {
  AnthropicAdapter,
  CachedEmbedder,
  GatewayStore,
  HashingEmbedder,
  IntelligenceGateway,
  OpenAIAdapter,
  OpenAIEmbedder,
  ScriptedAdapter,
  type Embedder,
  type ModelProviderAdapter,
} from "@forge/intelligence";
import { MemoryService } from "@forge/memory";
import {
  DockerDriver,
  ProcessDriver,
  SandboxClient,
  SandboxController,
  type SandboxApi,
} from "@forge/sandbox";
import { createDefaultRegistry, GitHubClient, ToolGateway, type ToolRegistry } from "@forge/tools";
import { AgentRuntime, createDemoScript } from "@forge/agent-runtime";
import { providerMode, type PlatformConfig } from "./config.js";

export interface Platform {
  config: PlatformConfig;
  dbHandle: DbHandle;
  redis: Redis;
  intelligence: IntelligenceGateway;
  embedder: Embedder;
  memory: MemoryService;
  sandbox: SandboxApi;
  sandboxMode: "remote" | "in-process-docker" | "in-process-unisolated";
  registry: ToolRegistry;
  tools: ToolGateway;
  runtime: AgentRuntime;
  github: GitHubClient | null;
  providerMode: "live" | "scripted";
  close(): Promise<void>;
}

function parseClearance(spec: string): Record<string, DataClassification> {
  return Object.fromEntries(
    spec
      .split(",")
      .map((p) => p.split(":").map((s) => s.trim()))
      .filter(
        (p): p is [string, DataClassification] =>
          p.length === 2 &&
          Boolean(p[0]) &&
          ["public", "internal", "confidential", "restricted"].includes(p[1]!),
      ),
  );
}

/** The shared core every FORGE process needs: database, Redis, the intelligence gateway and memory. */
export interface Core {
  config: PlatformConfig;
  dbHandle: DbHandle;
  redis: Redis;
  intelligence: IntelligenceGateway;
  embedder: Embedder;
  memory: MemoryService;
  providerMode: "live" | "scripted";
  close(): Promise<void>;
}

export function createCore(
  config: PlatformConfig,
  opts: { applicationName?: string; dbPoolSize?: number } = {},
): Core {
  const dbHandle = createDb(config.DATABASE_URL, {
    max: opts.dbPoolSize ?? 10,
    applicationName: opts.applicationName ?? "forge",
  });
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 3, lazyConnect: false });

  const adapters: ModelProviderAdapter[] = [];
  if (config.ANTHROPIC_API_KEY) adapters.push(new AnthropicAdapter({ apiKey: config.ANTHROPIC_API_KEY }));
  if (config.OPENAI_API_KEY) adapters.push(new OpenAIAdapter({ apiKey: config.OPENAI_API_KEY }));
  // The scripted provider is always registered, so scripted routing policies keep working; it is
  // labelled "scripted" in every record it produces.
  adapters.push(new ScriptedAdapter(createDemoScript()));

  const embedder: Embedder = new CachedEmbedder(
    config.OPENAI_API_KEY
      ? new OpenAIEmbedder(new OpenAI({ apiKey: config.OPENAI_API_KEY }), config.OPENAI_EMBEDDING_MODEL)
      : new HashingEmbedder(),
    redis,
  );
  const intelligence = new IntelligenceGateway({
    adapters,
    store: new GatewayStore(dbHandle.db),
    redis,
    embedder,
    cacheKeyBase64: config.FORGE_CACHE_KEY,
    providerClearance: parseClearance(config.FORGE_PROVIDER_CLEARANCE),
  });
  const memory = new MemoryService(dbHandle.db, embedder);
  return {
    config,
    dbHandle,
    redis,
    intelligence,
    embedder,
    memory,
    providerMode: providerMode(config),
    async close() {
      redis.disconnect();
      await dbHandle.close();
    },
  };
}

export async function createPlatform(
  config: PlatformConfig,
  opts: { applicationName?: string; dbPoolSize?: number; sandbox?: SandboxApi } = {},
): Promise<Platform> {
  const core = createCore(config, opts);
  const { dbHandle, redis, intelligence, embedder, memory } = core;

  let sandbox: SandboxApi;
  let sandboxMode: Platform["sandboxMode"];
  if (opts.sandbox) {
    sandbox = opts.sandbox;
    sandboxMode = "in-process-unisolated";
  } else if (config.SANDBOX_URL && config.SANDBOX_SECRET) {
    sandbox = new SandboxClient(config.SANDBOX_URL, config.SANDBOX_SECRET);
    sandboxMode = "remote";
  } else if (config.FORGE_ALLOW_PROCESS_SANDBOX) {
    mkdirSync(config.FORGE_SANDBOX_ROOT, { recursive: true });
    const controller = new SandboxController(config.FORGE_SANDBOX_ROOT, new ProcessDriver());
    await controller.load();
    sandbox = controller;
    sandboxMode = "in-process-unisolated";
  } else {
    mkdirSync(config.FORGE_SANDBOX_ROOT, { recursive: true });
    const controller = new SandboxController(config.FORGE_SANDBOX_ROOT, new DockerDriver());
    await controller.load();
    sandbox = controller;
    sandboxMode = "in-process-docker";
  }

  const registry = createDefaultRegistry(dbHandle.db);
  const tools = new ToolGateway(dbHandle.db, registry, redis);
  const runtime = new AgentRuntime(dbHandle.db, intelligence, tools, registry, memory);
  const github = GitHubClient.fromEnv({
    GITHUB_TOKEN: config.GITHUB_TOKEN,
    GITHUB_APP_ID: config.GITHUB_APP_ID,
    GITHUB_APP_PRIVATE_KEY: config.GITHUB_APP_PRIVATE_KEY,
    GITHUB_APP_INSTALLATION_ID: config.GITHUB_APP_INSTALLATION_ID,
  });

  return {
    config,
    dbHandle,
    redis,
    intelligence,
    embedder,
    memory,
    sandbox,
    sandboxMode,
    registry,
    tools,
    runtime,
    github,
    providerMode: core.providerMode,
    close: core.close,
  };
}
