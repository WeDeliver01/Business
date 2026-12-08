import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module.js";
import type { ApiContext } from "./context.js";

/** Builds the HTTP application; main.ts and the tests both use it. */
export async function createApiApp(
  ctx: ApiContext,
  opts: { logger?: boolean } = {},
): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.forRoot(ctx), {
    logger: opts.logger === false ? false : ["error", "warn"],
    bodyParser: true,
  });
  app.setGlobalPrefix("api/v1");
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.useBodyParser("json", { limit: "2mb" });
  app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
  app.enableShutdownHooks();
  return app;
}
