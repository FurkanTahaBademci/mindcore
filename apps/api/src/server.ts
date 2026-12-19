import Fastify, { type FastifyError } from "fastify";
import { AppError } from "@mindcore/core";
import { authHook } from "./auth.ts";
import type { Deps } from "./deps.ts";
import { identityModule } from "./modules/identity/routes.ts";
import { projectsModule } from "./modules/projects/routes.ts";
import { memoryModule } from "./modules/memory/routes.ts";
import { mcpModule } from "./modules/mcp/routes.ts";
import { embeddingsModule } from "./modules/embeddings/routes.ts";
import { authModules } from "./modules/auth/routes.ts";
import { adminModule } from "./modules/admin/routes.ts";

/**
 * Modül listesi. Her modül kendi rotalarını ve servisini taşır; yeni bir yetenek
 * (ör. dosya sürümleri, sınıflandırma) yeni bir modül olarak buraya eklenir.
 */
const MODULES = [identityModule, projectsModule, memoryModule, mcpModule, embeddingsModule, adminModule];

export async function buildServer(deps: Deps) {
  const app = Fastify({
    logger: { level: deps.config.logLevel, redact: ["req.headers.authorization", "req.headers.cookie"] },
    bodyLimit: 10 * 1024 * 1024,
    // Caddy arkasında req.ip gerçek istemci IP'si olsun (giriş hız sınırı için).
    trustProxy: deps.config.trustProxy,
  });

  app.decorateRequest("auth", null as never);

  app.setErrorHandler((err: FastifyError, req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.status).send({ error: err.code, message: err.message });
    }
    const pgCode = (err as { code?: string }).code;
    if (pgCode === "23505") {
      return reply.status(409).send({ error: "conflict", message: "Kayıt zaten var" });
    }
    if (err.statusCode && err.statusCode < 500) {
      return reply.status(err.statusCode).send({ error: "bad_request", message: err.message });
    }
    req.log.error(err);
    return reply.status(500).send({ error: "internal", message: "Sunucu hatası" });
  });

  app.get("/health", async () => {
    await deps.db.query("SELECT 1");
    return { ok: true };
  });

  const auth = authModules(deps);
  // Kimliksiz uçlar: giriş ve davet bağlantıları.
  await app.register(auth.publicRoutes);

  // Kimlik doğrulaması gereken her şey bu kapsamda.
  await app.register(async (scope) => {
    scope.addHook("onRequest", authHook(deps));
    await scope.register(auth.protectedRoutes);
    for (const mod of MODULES) await scope.register(mod(deps));
  });

  return app;
}
