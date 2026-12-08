import { hostname } from "node:os";
import { createLogger, startTracing, stopTracing } from "@forge/observability";
import { createPlatform, loadConfig } from "@forge/platform";
import { startMonitors } from "./monitors.js";
import { createForgeWorker } from "./worker.js";

const log = createLogger("forge-worker");

async function main() {
  await startTracing("forge-worker");
  const config = loadConfig();
  const platform = await createPlatform(config, { applicationName: "forge-worker" });
  const workerId = `worker-${hostname()}-${process.pid}`;
  log.info(
    {
      providerMode: platform.providerMode,
      sandboxMode: platform.sandboxMode,
      github: Boolean(platform.github),
    },
    "starting worker",
  );
  if (platform.sandboxMode === "in-process-unisolated")
    log.warn("Sandboxes run without container isolation (FORGE_ALLOW_PROCESS_SANDBOX). Development only.");
  const { worker, connection } = await createForgeWorker({
    deps: {
      db: platform.dbHandle.db,
      sandbox: platform.sandbox,
      runtime: platform.runtime,
      memory: platform.memory,
      github: platform.github,
    },
    address: config.TEMPORAL_ADDRESS,
    namespace: config.TEMPORAL_NAMESPACE,
  });
  const stopMonitors = startMonitors(platform.dbHandle.db, platform.intelligence, workerId, log, {
    providerMode: platform.providerMode,
    sandboxMode: platform.sandboxMode,
  });
  const shutdown = () => {
    log.info("shutting down");
    worker.shutdown();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  await worker.run();
  stopMonitors();
  await connection.close();
  await platform.close();
  await stopTracing();
}

main().catch((err: unknown) => {
  log.error({ err }, "worker failed");
  process.exit(1);
});
