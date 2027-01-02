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
import { oauthModules } from "./modules/oauth/routes.ts";
import { teamsModule } from "./modules/teams/routes.ts";
import { sharingModule } from "./modules/sharing/routes.ts";
import { tasksModule } from "./modules/tasks/routes.ts";
import { codeGraphModule, codeGraphUploadRoutes } from "./modules/code-graph/routes.ts";
import { loggerOptions, redactUrl } from "./lib/log-redact.ts";
import { createWebHandler } from "./lib/web-static.ts";

/**
 * Modül listesi. Her modül kendi rotalarını ve servisini taşır; yeni bir yetenek
 * (ör. dosya sürümleri, sınıflandırma) yeni bir modül olarak buraya eklenir.
 */
const MODULES = [
  identityModule,
  teamsModule,
  projectsModule,
  tasksModule,
  memoryModule,
  sharingModule,
  mcpModule,
  embeddingsModule,
  adminModule,
  codeGraphModule,
];

export async function buildServer(deps: Deps) {
  const app = Fastify({
    // URL'deki davet belirteci ve OAuth sorgu parametreleri loglanmaz (lib/log-redact.ts).
    logger: loggerOptions(deps.config.logLevel),
    bodyLimit: 10 * 1024 * 1024,
    // Caddy aynı makinede (127.0.0.1) çalışır ve X-Forwarded-For'u gerçek istemci IP'siyle
    // ezer; yalnızca bu geri döngü sekmesine güvenilir, istemcinin yazdığı XFF yok sayılır.
    trustProxy: deps.config.trustProxy ? ["127.0.0.1", "::1"] : false,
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

  // Varsayılan 404 logu ham URL'yi yazar; maskelenmiş URL ile kendimiz loglarız.
  const web = deps.config.webDir ? createWebHandler(deps.config.webDir) : null;
  app.setNotFoundHandler((req, reply) => {
    if (web?.(req, reply)) return reply;
    req.log.info({ url: redactUrl(req.url), method: req.method }, "Rota bulunamadı");
    return reply.status(404).send({ error: "not_found", message: "Bulunamadı" });
  });

  app.get("/health", async () => {
    await deps.db.query("SELECT 1");
    return { ok: true };
  });

  const auth = authModules(deps);
  // Kimliksiz uçlar: giriş ve davet bağlantıları.
  await app.register(auth.publicRoutes);
  // Kimliksiz OAuth keşif/kayıt/belirteç uçları (docs/MCP-OAUTH.md).
  const oauth = oauthModules(deps);
  await app.register(oauth.publicRoutes);
  // Kod grafiği yükleme uçları: kimlik adresteki tek kullanımlık token (docs/CODE-GRAPH.md).
  await app.register(codeGraphUploadRoutes(deps));

  // Kimlik doğrulaması gereken her şey bu kapsamda.
  await app.register(async (scope) => {
    scope.addHook("onRequest", authHook(deps));
    await scope.register(auth.protectedRoutes);
    await scope.register(oauth.protectedRoutes);
    for (const mod of MODULES) await scope.register(mod(deps));
  });

  return app;
}
