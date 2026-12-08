import type { Redis } from "ioredis";
import type { Database } from "@forge/database";
import type { IntelligenceGateway } from "@forge/intelligence";
import type { MemoryService } from "@forge/memory";
import type { SandboxApi } from "@forge/sandbox";
import type { EventBus } from "./events/event-bus.js";
import type { Orchestrator } from "./orchestrator.js";

export const CTX = Symbol("FORGE_API_CONTEXT");

export interface ApiContext {
  db: Database;
  /** Connection string for the forge_app role, used for LISTEN in the event stream. */
  databaseUrl: string;
  redis: Redis | null;
  orchestrator: Orchestrator;
  events: EventBus | null;
  memory: MemoryService;
  intelligence: IntelligenceGateway | null;
  sandbox: SandboxApi | null;
  providerMode: "live" | "scripted";
  sandboxMode: string;
  /** Cookies are marked Secure unless explicitly running over plain HTTP in development. */
  secureCookies: boolean;
  sessionHours: number;
  /** Development and demo only: allow file:// repository URLs. */
  allowLocalRepositories: boolean;
}
