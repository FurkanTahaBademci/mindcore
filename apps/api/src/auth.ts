import type { FastifyReply, FastifyRequest } from "fastify";
import { AccountSuspended, AppError, Unauthorized, type AccessContext } from "@mindcore/core";
import { findUserByApiKeyHash, findUserByOAuthAccessToken, findWebSession, loadAccessContext, touchWebSession, type User } from "@mindcore/db";
import { hashApiKey } from "./lib/api-keys.ts";
import { OAUTH_ACCESS_PREFIX, sha256Hex } from "./lib/oauth-tokens.ts";
import {
  hashToken,
  readSessionToken,
  SESSION_TOUCH_MS,
  SESSION_TTL_MS,
  sessionCookie,
} from "./lib/session-cookie.ts";
import type { Deps } from "./deps.ts";

export interface AuthInfo {
  user: User;
  access: AccessContext;
  /** Çerezle gelindiyse web oturumunun id'si; API anahtarında yok. */
  sessionId?: string;
}

declare module "fastify" {
  interface FastifyRequest {
    auth: AuthInfo;
  }
}

/** Çerezle yapılan durum değiştiren isteklerde aranan başlık (CSRF koruması). */
export const CSRF_HEADER = "x-requested-with";
export const CSRF_VALUE = "mindcore-web";

/**
 * İki yoldan kimlik doğrular:
 *  - "Authorization: Bearer mc_…" (eklentiler, MCP, betikler) — başlık varsa yalnızca bu denenir;
 *  - oturum çerezi (web paneli; üretimde __Host-mc_session, yerelde mc_session) — GET/HEAD dışındaki isteklerde CSRF başlığı zorunlu.
 * Askıdaki kullanıcı her iki yolda da 403 account_suspended alır.
 */
export function authHook(deps: Deps) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const header = req.headers.authorization;
    let user: User | null;
    let sessionId: string | undefined;

    if (header !== undefined) {
      const token = header.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
      if (!token) throw new Unauthorized("Authorization: Bearer <api-anahtarı> gerekli");
      if (token.startsWith(OAUTH_ACCESS_PREFIX)) {
        // OAuth erişim belirteçleri (mco_) yalnızca /mcp'de geçerlidir (docs/MCP-OAUTH.md).
        // Tek istisna: CLI'nin kod grafiği yükleme adresi alması (docs/CODE-GRAPH.md).
        const oauthRoute = req.routeOptions.url === "/mcp" || (req.method === "POST" && req.routeOptions.url === "/v1/projects/:id/graph/uploads");
        if (!oauthRoute) throw new Unauthorized("OAuth erişim belirteci yalnızca /mcp için geçerlidir");
        user = await findUserByOAuthAccessToken(deps.db, sha256Hex(token), `${deps.config.publicUrl}/mcp`);
        if (!user) throw new Unauthorized("Geçersiz, süresi dolmuş veya iptal edilmiş erişim belirteci");
      } else {
        user = await findUserByApiKeyHash(deps.db, hashApiKey(token));
        if (!user) throw new Unauthorized("Geçersiz veya iptal edilmiş API anahtarı");
      }
    } else {
      const token = readSessionToken(req.headers.cookie, deps.config.sessionCookieSecure);
      if (!token) throw new Unauthorized("Oturum açın veya Authorization: Bearer <api-anahtarı> gönderin");
      const session = await findWebSession(deps.db, hashToken(token));
      if (!session) throw new Unauthorized("Oturum geçersiz veya süresi dolmuş");
      if (req.method !== "GET" && req.method !== "HEAD" && req.headers[CSRF_HEADER] !== CSRF_VALUE) {
        throw new AppError(403, "csrf", `Çerezle yapılan isteklerde '${CSRF_HEADER}: ${CSRF_VALUE}' başlığı gerekli`);
      }
      user = session.user;
      sessionId = session.sessionId;
      // Kayan süre: her istekte değil, aralıklarla yazılır.
      if (user.status === "active" && Date.now() - session.lastSeenAt.getTime() > SESSION_TOUCH_MS) {
        await touchWebSession(deps.db, session.sessionId, SESSION_TTL_MS);
        reply.header("set-cookie", sessionCookie(token, deps.config.sessionCookieSecure));
      }
    }

    if (user.status === "suspended") throw new AccountSuspended();
    if (user.status !== "active") throw new Unauthorized("Hesap henüz etkinleştirilmemiş");
    req.auth = { user, access: await loadAccessContext(deps.db, user.id), sessionId };
  };
}

/**
 * Hesap ve yetki yönetimi (yönetim uçları, şifre değişikliği, API anahtarı oluşturma/iptal)
 * yalnızca web oturumuyla yapılır. Sızan bir API anahtarı (ya da MCP belirteci) bu yetkileri taşımaz.
 */
export function requireSession(req: FastifyRequest): void {
  if (!req.auth?.sessionId) {
    throw new AppError(403, "session_required", "Bu işlem yalnızca web panelinde oturum açarak yapılabilir");
  }
}
