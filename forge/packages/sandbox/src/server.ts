import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { SandboxController } from "./controller.js";
import { SandboxError } from "./types.js";

const MAX_BODY = 8 * 1024 * 1024;

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new SandboxError("invalid", "Request body too large");
    chunks.push(c as Buffer);
  }
  return chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
}

export function signRequest(
  secret: string,
  method: string,
  path: string,
  bodyText: string,
  timestamp: string,
): string {
  return createHmac("sha256", secret).update(`${timestamp}\n${method}\n${path}\n${bodyText}`).digest("hex");
}

/**
 * The sandbox controller's API. Every request is HMAC-signed with the controller's service secret
 * and a timestamp, so only the worker holding that secret can drive sandboxes.
 */
export function createSandboxServer(controller: SandboxController, secret: string): Server {
  if (secret.length < 32) throw new Error("The sandbox controller secret must be at least 32 characters");
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const send = (status: number, payload: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
    };
    try {
      const url = new URL(req.url ?? "/", "http://sandbox");
      if (req.method === "GET" && url.pathname === "/healthz") {
        return send(200, {
          ok: true,
          driver: controller.driverName,
          isolation: controller.isolation,
          sandboxes: controller.list().length,
        });
      }
      const raw = await body(req);
      const ts = String(req.headers["x-forge-timestamp"] ?? "");
      const sig = String(req.headers["x-forge-signature"] ?? "");
      const expected = signRequest(
        secret,
        req.method ?? "",
        url.pathname,
        raw && Object.keys(raw).length ? JSON.stringify(raw) : "",
        ts,
      );
      const fresh = Math.abs(Date.now() - Number(ts)) < 5 * 60_000;
      if (
        !fresh ||
        sig.length !== expected.length ||
        !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
      ) {
        return send(401, { error: "unauthorised" });
      }
      const parts = url.pathname.split("/").filter(Boolean);
      if (req.method === "GET" && url.pathname === "/sandboxes") return send(200, controller.list());
      if (req.method === "POST" && url.pathname === "/sandboxes")
        return send(201, await controller.create(raw as never));
      if (parts[0] !== "sandboxes" || !parts[1]) return send(404, { error: "not_found" });
      const id = parts[1];
      const action = parts[2];
      if (req.method === "DELETE" && !action) {
        await controller.destroy(id);
        return send(204, {});
      }
      if (req.method === "GET" && !action) return send(200, await controller.info(id));
      if (req.method !== "POST") return send(405, { error: "method_not_allowed" });
      switch (action) {
        case "exec":
          return send(
            200,
            await controller.exec(id, String(raw.command ?? ""), {
              timeoutMs: raw.timeoutMs as number | undefined,
            }),
          );
        case "read":
          return send(
            200,
            await controller.readFile(
              id,
              String(raw.path ?? ""),
              raw as { startLine?: number; endLine?: number },
            ),
          );
        case "write":
          return send(200, await controller.writeFile(id, String(raw.path ?? ""), String(raw.content ?? "")));
        case "list":
          return send(200, await controller.listFiles(id, raw as { prefix?: string; limit?: number }));
        case "search":
          return send(
            200,
            await controller.search(id, String(raw.pattern ?? ""), raw as { glob?: string; limit?: number }),
          );
        case "diff":
          return send(200, await controller.diff(id));
        case "commit":
          return send(
            200,
            await controller.commit(
              id,
              String(raw.message ?? "FORGE change"),
              raw.author as { name: string; email: string },
            ),
          );
        case "push":
          return send(200, await controller.push(id, String(raw.remoteUrl ?? ""), String(raw.token ?? "")));
        case "patch":
          return send(200, await controller.applyPatch(id, String(raw.patch ?? "")));
        default:
          return send(404, { error: "not_found" });
      }
    } catch (err) {
      if (err instanceof SandboxError) {
        const status =
          err.code === "not_found"
            ? 404
            : err.code === "path_denied" || err.code === "command_denied"
              ? 403
              : err.code === "invalid"
                ? 400
                : 500;
        return send(status, { error: err.code, message: err.message });
      }
      return send(500, { error: "failed", message: (err as Error).message });
    }
  });
}
