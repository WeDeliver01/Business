import { createLogger, startTracing, stopTracing } from "@forge/observability";
import { createCore, loadConfig } from "@forge/platform";
import { SandboxClient } from "@forge/sandbox";
import type { ApiContext } from "./context.js";
import { EventBus } from "./events/event-bus.js";
import { TemporalOrchestrator, UnavailableOrchestrator, type Orchestrator } from "./orchestrator.js";
import { createApiApp } from "./server.js";

const log = createLogger("forge-api");

async function main() {
  await startTracing("forge-api");
  const config = loadConfig();
  const core = createCore(config, { applicationName: "forge-api" });

  let orchestrator: Orchestrator;
  try {
    orchestrator = await TemporalOrchestrator.connect(config.TEMPORAL_ADDRESS, config.TEMPORAL_NAMESPACE);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    log.warn({ reason }, "Temporal unreachable; the API starts read-only for workflows");
    orchestrator = new UnavailableOrchestrator(reason);
  }

  const events = new EventBus(config.DATABASE_URL);
  await events.start().catch((err: unknown) => log.warn({ err }, "event stream unavailable"));

  const sandbox =
    config.SANDBOX_URL && config.SANDBOX_SECRET
      ? new SandboxClient(config.SANDBOX_URL, config.SANDBOX_SECRET)
      : null;
  const ctx: ApiContext = {
    db: core.dbHandle.db,
    databaseUrl: config.DATABASE_URL,
    redis: core.redis,
    orchestrator,
    events,
    memory: core.memory,
    intelligence: core.intelligence,
    sandbox,
    providerMode: core.providerMode,
    sandboxMode: sandbox
      ? "remote"
      : config.FORGE_ALLOW_PROCESS_SANDBOX
        ? "in-process-unisolated (worker)"
        : "in-process-docker (worker)",
    secureCookies: process.env.FORGE_SECURE_COOKIES !== "false",
    sessionHours: Number(process.env.FORGE_SESSION_HOURS ?? 12),
    allowLocalRepositories: process.env.FORGE_ALLOW_LOCAL_REPOS === "true",
  };

  const app = await createApiApp(ctx);
  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port, process.env.HOST ?? "0.0.0.0");
  log.info({ port, providerMode: ctx.providerMode, temporal: orchestrator.available }, "API listening");

  const shutdown = async () => {
    log.info("shutting down");
    // A hung dependency must not keep the process alive past the orchestrator's grace period.
    setTimeout(() => process.exit(1), 10_000).unref();
    await events.stop();
    await app.close();
    await orchestrator.close();
    await core.close();
    await stopTracing();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());
}

main().catch((err: unknown) => {
  log.error({ err }, "API failed to start");
  process.exit(1);
});
