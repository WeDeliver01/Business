import { mkdirSync } from "node:fs";
import { createLogger } from "@forge/observability";
import { createSandboxServer, DockerDriver, SandboxController } from "@forge/sandbox";

const log = createLogger("forge-sandbox-controller");

/**
 * The only FORGE process that talks to Docker. Workers drive it over HMAC-signed HTTP, so the
 * Docker socket never sits next to model output or credentials.
 *
 * FORGE_SANDBOX_ROOT must be the same path inside this container and on the Docker host: sandbox
 * containers bind-mount workspaces from it, and the Docker daemon resolves that path on the host.
 */
async function main() {
  const secret = process.env.SANDBOX_SECRET ?? "";
  if (secret.length < 32) throw new Error("SANDBOX_SECRET must be at least 32 characters");
  const root = process.env.FORGE_SANDBOX_ROOT ?? "/var/lib/forge/sandboxes";
  mkdirSync(root, { recursive: true });
  const controller = new SandboxController(root, new DockerDriver());
  await controller.load();
  const server = createSandboxServer(controller, secret);
  const port = Number(process.env.PORT ?? 7070);
  server.listen(port, process.env.HOST ?? "0.0.0.0", () =>
    log.info(
      { port, root, driver: controller.driverName, sandboxes: controller.list().length },
      "sandbox controller listening",
    ),
  );
  const shutdown = () => {
    log.info("shutting down");
    setTimeout(() => process.exit(1), 10_000).unref();
    server.close(() => process.exit(0));
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

main().catch((err: unknown) => {
  log.error({ err }, "sandbox controller failed to start");
  process.exit(1);
});
