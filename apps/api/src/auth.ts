import type { FastifyRequest } from "fastify";
import { Unauthorized, type AccessContext } from "@mindcore/core";
import { findUserByApiKeyHash, loadAccessContext, type User } from "@mindcore/db";
import { hashApiKey } from "./lib/api-keys.ts";
import type { Deps } from "./deps.ts";

export interface AuthInfo {
  user: User;
  access: AccessContext;
}

declare module "fastify" {
  interface FastifyRequest {
    auth: AuthInfo;
  }
}

/** "Authorization: Bearer mc_…" başlığını doğrular ve isteğe yetki bağlamını ekler. */
export function authHook(deps: Deps) {
  return async (req: FastifyRequest) => {
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
    if (!token) throw new Unauthorized("Authorization: Bearer <api-anahtarı> gerekli");
    const user = await findUserByApiKeyHash(deps.db, hashApiKey(token));
    if (!user) throw new Unauthorized("Geçersiz veya iptal edilmiş API anahtarı");
    req.auth = { user, access: await loadAccessContext(deps.db, user.id) };
  };
}
