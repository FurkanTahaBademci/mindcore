import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { AcceptInvitationInput, ChangePasswordInput, LoginInput, RegisterInput } from "@mindcore/core";
import { parse } from "../../lib/validate.ts";
import { clearedSessionCookie, sessionCookie } from "../../lib/session-cookie.ts";
import { requireSession } from "../../auth.ts";
import type { Deps } from "../../deps.ts";
import { authService, type ClientMeta } from "./service.ts";

const TokenParam = z.object({ token: z.string().min(1).max(200) });

/** Kimlik uçlarının gövdesi küçüktür; 10 MiB'lık genel sınır yerine 16 KiB. */
const small = { bodyLimit: 16 * 1024 };

const clientMeta = (req: FastifyRequest): ClientMeta => ({
  ip: req.ip,
  userAgent: req.headers["user-agent"]?.slice(0, 500),
});

/**
 * Web paneli kimlik uçları. Giriş ve davet uçları kimliksizdir (auth kancasının dışında
 * kaydedilir); çıkış ve şifre değişikliği kimlik ister.
 */
export function authModules(deps: Deps): { publicRoutes: FastifyPluginAsync; protectedRoutes: FastifyPluginAsync } {
  const svc = authService(deps);
  const secure = deps.config.sessionCookieSecure;

  const publicRoutes: FastifyPluginAsync = async (app) => {
    app.post("/v1/auth/login", small, async (req, reply) => {
      const { user, token } = await svc.login(parse(LoginInput, req.body), clientMeta(req));
      return reply.header("set-cookie", sessionCookie(token, secure)).send({ user });
    });

    app.get("/v1/auth/config", async () => svc.publicConfig());

    app.post("/v1/auth/register", small, async (req, reply) =>
      reply.status(202).send(await svc.register(parse(RegisterInput, req.body), clientMeta(req))),
    );

    app.get("/v1/auth/invitations/:token", (req) =>
      svc.getInvitation(parse(TokenParam, req.params).token, clientMeta(req)),
    );

    app.post("/v1/auth/invitations/:token/accept", small, async (req, reply) => {
      const { user, token } = await svc.acceptInvitation(
        parse(TokenParam, req.params).token,
        parse(AcceptInvitationInput, req.body),
        clientMeta(req),
      );
      return reply.header("set-cookie", sessionCookie(token, secure)).send({ user });
    });
  };

  const protectedRoutes: FastifyPluginAsync = async (app) => {
    app.post("/v1/auth/logout", async (req, reply) => {
      await svc.logout(req.auth);
      return reply.header("set-cookie", clearedSessionCookie(secure)).status(204).send();
    });

    app.post("/v1/auth/password", small, async (req, reply) => {
      requireSession(req);
      await svc.changePassword(req.auth, parse(ChangePasswordInput, req.body), clientMeta(req));
      return reply.status(204).send();
    });
  };

  return { publicRoutes, protectedRoutes };
}
