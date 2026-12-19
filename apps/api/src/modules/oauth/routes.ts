import type { FastifyError, FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { AppError } from "@mindcore/core";
import { IdParam, parse } from "../../lib/validate.ts";
import { FailureLimiter } from "../../lib/rate-limit.ts";
import type { Deps } from "../../deps.ts";
import { requireSession } from "../../auth.ts";
import { AuthorizePageError, OAuthError, oauthService, oauthUrls } from "./service.ts";
import { OAUTH_SCOPE } from "../../lib/oauth-tokens.ts";

/** Dinamik kayıt: IP başına saatte en fazla bu kadar istemci. */
const REGISTER_MAX = 60;
const REGISTER_WINDOW_MS = 60 * 60 * 1000;
/**
 * Belirteç ucu: IP başına 10 dakikada en fazla bu kadar BAŞARISIZ istek. Başarılı istekler sayılmaz,
 * çünkü claude.ai gibi sunucu taraflı istemciler birçok kullanıcı adına aynı IP'den gelir.
 */
const TOKEN_FAIL_MAX = 60;
const TOKEN_FAIL_WINDOW_MS = 10 * 60 * 1000;

const CORS_PATHS = new Set([
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
  "/oauth/register",
  "/oauth/token",
  "/oauth/revoke",
]);

/**
 * Tarayıcıda çalışan MCP istemcileri (ör. MCP Inspector) keşif, kayıt ve belirteç uçlarını
 * doğrudan çağırır. Bu uçlar çerez kullanmadığından `*` güvenlidir; /v1/* ve /mcp'ye CORS eklenmez.
 */
function cors(reply: FastifyReply) {
  reply
    .header("access-control-allow-origin", "*")
    .header("access-control-allow-methods", "GET, POST, OPTIONS")
    .header("access-control-allow-headers", "authorization, content-type, mcp-protocol-version")
    .header("access-control-max-age", "86400");
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function errorPage(message: string) {
  return `<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>MINDCORE — bağlantı hatası</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>body{font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem;line-height:1.5}</style>
</head><body><h1>Bağlantı kurulamadı</h1><p>${escapeHtml(message)}</p>
<p>Yapay zekâ aracınızda MINDCORE bağlantısını kaldırıp yeniden ekleyin.</p></body></html>`;
}

/** Authorization: Basic ile kimlik bildiren genel istemcilerden client_id'yi alır (gizli anahtar yok sayılır). */
function basicClientId(req: FastifyRequest): string | undefined {
  const h = req.headers.authorization;
  if (!h?.startsWith("Basic ")) return undefined;
  try {
    const decoded = Buffer.from(h.slice(6).trim(), "base64").toString("utf8");
    const id = decoded.split(":")[0];
    return id ? decodeURIComponent(id) : undefined;
  } catch {
    return undefined;
  }
}

const formBody = (body: unknown): Record<string, unknown> =>
  body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : {};

/**
 * /mcp için 401 yanıtlarına RFC 9728 §5.1 WWW-Authenticate başlığını ekler (mcp modülü onSend kancası).
 * Belirteç gönderilmiş ama geçersizse error="invalid_token" (RFC 6750 §3.1).
 */
export function mcpAuthChallenge(deps: Deps) {
  const { resourceMetadata } = oauthUrls(deps.config.publicUrl);
  return async (req: FastifyRequest, reply: FastifyReply, payload: unknown) => {
    if (reply.statusCode === 401) {
      const parts = [`resource_metadata="${resourceMetadata}"`, `scope="${OAUTH_SCOPE}"`];
      if (req.headers.authorization) parts.unshift(`error="invalid_token"`);
      reply.header("www-authenticate", `Bearer ${parts.join(", ")}`);
    }
    return payload;
  };
}

/**
 * Tek tıkla MCP bağlantısı (docs/MCP-OAUTH.md). Keşif ve OAuth uçları kimliksizdir; onay ve
 * bağlı uygulamalar uçları web oturumu (çerez) ister.
 */
export function oauthModules(deps: Deps): { publicRoutes: FastifyPluginAsync; protectedRoutes: FastifyPluginAsync } {
  const svc = oauthService(deps);
  const registerLimiter = new FailureLimiter(REGISTER_MAX, REGISTER_WINDOW_MS);
  const tokenLimiter = new FailureLimiter(TOKEN_FAIL_MAX, TOKEN_FAIL_WINDOW_MS);

  const publicRoutes: FastifyPluginAsync = async (app) => {
    // Belirteç/iptal uçları RFC 6749 gereği form-urlencoded alır (yalnızca bu kapsamda).
    app.addContentTypeParser(
      "application/x-www-form-urlencoded",
      { parseAs: "string", bodyLimit: 64 * 1024 },
      (_req, body, done) => {
        const out: Record<string, string> = {};
        for (const [k, v] of new URLSearchParams(body as string)) if (!(k in out)) out[k] = v;
        done(null, out);
      },
    );

    app.addHook("onRequest", async (req, reply) => {
      if (CORS_PATHS.has(req.routeOptions.url ?? "")) cors(reply);
    });

    app.setErrorHandler((err: FastifyError, req, reply) => {
      reply.header("cache-control", "no-store");
      if (err instanceof OAuthError) {
        return reply.status(err.status).send({ error: err.error, error_description: err.description });
      }
      if (err instanceof AppError) {
        return reply.status(err.status).send({ error: err.code, error_description: err.message });
      }
      if (err.statusCode && err.statusCode < 500) {
        return reply.status(err.statusCode).send({ error: "invalid_request", error_description: err.message });
      }
      req.log.error(err);
      return reply.status(500).send({ error: "server_error", error_description: "Sunucu hatası" });
    });

    for (const path of CORS_PATHS) app.options(path, async (_req, reply) => reply.status(204).send());

    const prm = async () => svc.protectedResourceMetadata();
    app.get("/.well-known/oauth-protected-resource", prm);
    app.get("/.well-known/oauth-protected-resource/mcp", prm);
    app.get("/.well-known/oauth-authorization-server", async () => svc.authorizationServerMetadata());

    app.post("/oauth/register", async (req, reply) => {
      if (registerLimiter.isBlocked(req.ip)) {
        return reply
          .status(429)
          .header("retry-after", String(REGISTER_WINDOW_MS / 1000))
          .send({ error: "too_many_requests", error_description: "Çok fazla istemci kaydı; daha sonra deneyin" });
      }
      registerLimiter.fail(req.ip);
      const client = await svc.register(req.body, req.ip);
      return reply.status(201).header("cache-control", "no-store").send(client);
    });

    app.get("/oauth/authorize", async (req, reply) => {
      reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
      try {
        const { location } = await svc.authorize(formBody(req.query));
        const target = location.startsWith("/") ? `${deps.config.publicUrl}${location}` : location;
        return reply.redirect(target, 302);
      } catch (err) {
        if (!(err instanceof AuthorizePageError)) throw err;
        return reply.status(400).type("text/html; charset=utf-8").send(errorPage(err.message));
      }
    });

    app.post("/oauth/token", async (req, reply) => {
      reply.header("cache-control", "no-store").header("pragma", "no-cache");
      if (tokenLimiter.isBlocked(req.ip)) {
        return reply
          .status(429)
          .header("retry-after", String(TOKEN_FAIL_WINDOW_MS / 1000))
          .send({ error: "too_many_requests", error_description: "Çok fazla hatalı istek; daha sonra deneyin" });
      }
      try {
        return await svc.token(formBody(req.body), basicClientId(req));
      } catch (err) {
        tokenLimiter.fail(req.ip);
        throw err;
      }
    });

    app.post("/oauth/revoke", async (req, reply) => {
      await svc.revoke(formBody(req.body), basicClientId(req));
      return reply.header("cache-control", "no-store").status(200).send();
    });
  };

  const protectedRoutes: FastifyPluginAsync = async (app) => {
    // Onay ve bağlantı yönetimi yalnızca web panelinden (çerez oturumu): API anahtarı veya
    // OAuth belirteciyle bir istemci kendi kendine onay veremez.
    app.addHook("preHandler", async (req) => requireSession(req));

    app.get("/v1/oauth/requests/:id", (req) => svc.getRequest(req.auth.user.id, parse(IdParam, req.params).id));
    app.post("/v1/oauth/requests/:id/approve", (req) => svc.approve(req.auth.user.id, parse(IdParam, req.params).id));
    app.post("/v1/oauth/requests/:id/deny", (req) => svc.deny(req.auth.user.id, parse(IdParam, req.params).id));

    app.get("/v1/oauth/grants", async (req) => ({ grants: await svc.listGrants(req.auth.user.id) }));
    app.delete("/v1/oauth/grants/:id", async (req, reply) => {
      await svc.revokeGrant(req.auth.user.id, parse(IdParam, req.params).id);
      return reply.status(204).send();
    });
  };

  return { publicRoutes, protectedRoutes };
}
