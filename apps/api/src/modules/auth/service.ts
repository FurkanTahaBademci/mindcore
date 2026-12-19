import {
  AccountSuspended,
  AppError,
  BadRequest,
  type AcceptInvitationInput,
  type ChangePasswordInput,
  type LoginInput,
} from "@mindcore/core";
import * as repo from "@mindcore/db";
import { dummyPasswordHash, hashPassword, verifyPassword } from "../../lib/passwords.ts";
import { FailureLimiter } from "../../lib/rate-limit.ts";
import { generateToken, hashToken, SESSION_TTL_MS } from "../../lib/session-cookie.ts";
import type { AuthInfo } from "../../auth.ts";
import type { Deps } from "../../deps.ts";
import { createPersonalOrg } from "../identity/service.ts";

export interface ClientMeta {
  ip: string;
  userAgent?: string;
}

const invalidCredentials = () => new AppError(401, "invalid_credentials", "E-posta veya şifre hatalı");
const invalidInvitation = () =>
  new AppError(404, "invitation_invalid", "Bağlantı geçersiz, kullanılmış ya da süresi dolmuş");

/** Giriş hız sınırı: IP + e-posta başına 15 dakikada 10 başarısız deneme. */
const LOGIN_MAX_FAILURES = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

export function authService({ db }: Deps) {
  const limiter = new FailureLimiter(LOGIN_MAX_FAILURES, LOGIN_WINDOW_MS);

  async function startSession(userId: string, meta: ClientMeta) {
    const { token, hash } = generateToken();
    await repo.createWebSession(db, userId, hash, SESSION_TTL_MS, meta);
    return token;
  }

  /** Bağlantı hâlâ kullanılabilir mi: davet yalnızca davetli, sıfırlama yalnızca etkin hesaba. */
  async function findUsableInvitation(token: string) {
    const inv = await repo.findPendingInvitation(db, hashToken(token));
    const usable =
      inv && ((inv.kind === "invite" && inv.userStatus === "invited") || (inv.kind === "reset" && inv.userStatus === "active"));
    if (!usable) throw invalidInvitation();
    return inv;
  }

  return {
    async login(input: LoginInput, meta: ClientMeta) {
      const key = `${meta.ip}|${input.email.toLowerCase()}`;
      if (limiter.isBlocked(key)) {
        throw new AppError(429, "rate_limited", "Çok fazla başarısız deneme. Lütfen daha sonra tekrar deneyin.");
      }
      const creds = await repo.findUserCredentials(db, { email: input.email });
      // Kullanıcı yoksa da scrypt çalışır: yanıt süresinden e-postanın varlığı anlaşılmasın.
      const ok = await verifyPassword(input.password, creds?.passwordHash ?? (await dummyPasswordHash()));
      if (!creds?.passwordHash || !ok) {
        limiter.fail(key);
        throw invalidCredentials();
      }
      limiter.reset(key);
      if (creds.user.status === "suspended") throw new AccountSuspended();
      if (creds.user.status !== "active") throw invalidCredentials();
      const user = await repo.touchUserLogin(db, creds.user.id);
      return { user, token: await startSession(user.id, meta) };
    },

    async logout(auth: AuthInfo) {
      if (auth.sessionId) await repo.revokeWebSession(db, auth.sessionId);
    },

    /** Şifreyi değiştirir; mevcut oturum dışındaki tüm web oturumları iptal edilir. */
    async changePassword(auth: AuthInfo, input: ChangePasswordInput) {
      const creds = await repo.findUserCredentials(db, { id: auth.user.id });
      const ok = await verifyPassword(input.currentPassword, creds?.passwordHash ?? (await dummyPasswordHash()));
      if (!creds?.passwordHash || !ok) throw new BadRequest("Mevcut şifre hatalı");
      await repo.setUserPassword(db, auth.user.id, await hashPassword(input.newPassword));
      await repo.revokeUserWebSessions(db, auth.user.id, auth.sessionId);
    },

    async getInvitation(token: string) {
      const inv = await findUsableInvitation(token);
      return { email: inv.email, displayName: inv.displayName, kind: inv.kind, expiresAt: inv.expiresAt };
    },

    async acceptInvitation(token: string, input: AcceptInvitationInput, meta: ClientMeta) {
      const inv = await findUsableInvitation(token);
      const passwordHash = await hashPassword(input.password);
      // Tek kullanımlık: aynı anda iki kabulden yalnızca biri geçer.
      if (!(await repo.consumeInvitation(db, inv.id))) throw invalidInvitation();

      await repo.setUserPassword(db, inv.userId, passwordHash);
      let user = (await repo.updateUser(db, inv.userId, {
        displayName: input.displayName,
        ...(inv.kind === "invite" ? { status: "active" as const } : {}),
      }))!;
      if (inv.kind === "invite") {
        if (inv.orgId) await repo.upsertOrgMember(db, inv.orgId, user.id, "member");
        else await createPersonalOrg(db, user);
      } else {
        await repo.revokeUserWebSessions(db, user.id);
      }
      user = await repo.touchUserLogin(db, user.id);
      return { user, token: await startSession(user.id, meta) };
    },
  };
}
