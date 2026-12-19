import {
  AccountSuspended,
  AppError,
  BadRequest,
  type AcceptInvitationInput,
  type ChangePasswordInput,
  type LoginInput,
  type RegisterInput,
} from "@mindcore/core";
import * as repo from "@mindcore/db";
import { dummyPasswordHash, hashPassword, verifyPassword } from "../../lib/passwords.ts";
import { FailureLimiter } from "../../lib/rate-limit.ts";
import { revokeUserAccess } from "../../lib/revoke-access.ts";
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

const rateLimited = (message = "Çok fazla deneme. Lütfen daha sonra tekrar deneyin.") =>
  new AppError(429, "rate_limited", message);

const MINUTE = 60 * 1000;
/**
 * Hız sınırları (docs/WEB-API.md). Hepsi scrypt'ten ÖNCE kontrol edilir.
 *  - giriş: IP başına dakikada 30 istek (e-postadan bağımsız)
 *  - giriş: IP + e-posta başına 15 dakikada 10 başarısız deneme
 *  - giriş: e-posta başına 15 dakikada 30 başarısız deneme (dağıtık tahmine karşı; kilitleme
 *    silahı olmasın diye IP+e-posta sınırından gevşek tutuldu)
 *  - şifre değişikliği: IP başına dakikada 10 istek, kullanıcı başına 15 dakikada 10 hatalı şifre
 *  - davet bağlantısı (bakma + kabul): IP başına dakikada 30 istek
 */
export const LIMITS = {
  loginPerIp: { max: 30, windowMs: MINUTE },
  loginPerIpEmail: { max: 10, windowMs: 15 * MINUTE },
  loginPerEmail: { max: 30, windowMs: 15 * MINUTE },
  passwordPerIp: { max: 10, windowMs: MINUTE },
  passwordPerUser: { max: 10, windowMs: 15 * MINUTE },
  invitationPerIp: { max: 30, windowMs: MINUTE },
  registerPerIp: { max: 10, windowMs: 60 * MINUTE },
  registerPerEmail: { max: 3, windowMs: 60 * MINUTE },
} as const;

/**
 * Bu kadar başvuru onay bekliyorsa yeni kayıt geçici olarak kapanır (429): dağıtık bir
 * kayıt seli veritabanını ve yöneticinin listesini dolduramasın.
 */
export const MAX_PENDING_REGISTRATIONS = 500;

/** Kayıt yanıtı her durumda aynıdır (e-postanın kayıtlı olup olmadığı anlaşılmasın). */
export const REGISTER_RESPONSE = {
  status: "pending",
  message: "Başvurunuz alındı. Yönetici onayladığında giriş yapabilirsiniz.",
} as const;

const limiter = (l: { max: number; windowMs: number }) => new FailureLimiter(l.max, l.windowMs);

export function authService({ db, config }: Deps) {
  const registrationMode = config.registrationMode ?? "approval";
  const loginIp = limiter(LIMITS.loginPerIp);
  const loginPair = limiter(LIMITS.loginPerIpEmail);
  const loginEmail = limiter(LIMITS.loginPerEmail);
  const passwordIp = limiter(LIMITS.passwordPerIp);
  const passwordUser = limiter(LIMITS.passwordPerUser);
  const invitationIp = limiter(LIMITS.invitationPerIp);
  const registerIp = limiter(LIMITS.registerPerIp);
  const registerEmail = limiter(LIMITS.registerPerEmail);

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
      const email = input.email.toLowerCase();
      const pairKey = `${meta.ip}|${email}`;
      if (loginIp.hit(meta.ip) || loginPair.isBlocked(pairKey) || loginEmail.isBlocked(email)) {
        throw rateLimited("Çok fazla başarısız deneme. Lütfen daha sonra tekrar deneyin.");
      }
      const creds = await repo.findUserCredentials(db, { email: input.email });
      // Kullanıcı yoksa da scrypt çalışır: yanıt süresinden e-postanın varlığı anlaşılmasın.
      const ok = await verifyPassword(input.password, creds?.passwordHash ?? (await dummyPasswordHash()));
      if (!creds?.passwordHash || !ok) {
        loginPair.fail(pairKey);
        loginEmail.fail(email);
        throw invalidCredentials();
      }
      // E-posta sayacı sıfırlanmaz: saldırgan, gerçek kullanıcının girişiyle sayacı temizleyemesin.
      loginPair.reset(pairKey);
      if (creds.user.status === "suspended") throw new AccountSuspended();
      // Başvuru durumu yalnızca doğru şifreyle açıklanır (şifresiz durum keşfi yok).
      if (creds.user.status === "pending") {
        throw new AppError(403, "pending_approval", "Hesabınız yönetici onayı bekliyor");
      }
      if (creds.user.status === "rejected") {
        throw new AppError(403, "registration_rejected", "Kayıt başvurunuz onaylanmadı");
      }
      if (creds.user.status !== "active") throw invalidCredentials();
      const user = await repo.touchUserLogin(db, creds.user.id);
      return { user, token: await startSession(user.id, meta) };
    },

    /** Panelin kimliksiz okuduğu ayarlar (kayıt ekranı gösterilsin mi). */
    publicConfig() {
      return { registrationMode };
    },

    /**
     * Kendi kendine kayıt: hesap 'pending' açılır, yönetici onaylayınca giriş yapılabilir.
     * Yanıt her durumda aynıdır (202 REGISTER_RESPONSE): kayıtlı e-posta ayırt edilemez,
     * mevcut hesaplara (pending dahil) dokunulmaz; yalnızca reddedilmiş başvuru yenilenir.
     * scrypt her durumda çalışır: yanıt süresinden de e-postanın varlığı anlaşılmasın.
     */
    async register(input: RegisterInput, meta: ClientMeta) {
      if (registrationMode !== "approval") {
        throw new AppError(403, "registration_closed", "Kayıt kapalı; hesap yalnızca davetle açılır");
      }
      const email = input.email.toLowerCase();
      if (registerIp.hit(meta.ip) || registerEmail.hit(email)) throw rateLimited();
      if ((await repo.countPendingRegistrations(db)) >= MAX_PENDING_REGISTRATIONS) {
        throw rateLimited("Şu anda çok fazla bekleyen başvuru var. Lütfen daha sonra tekrar deneyin.");
      }
      const passwordHash = await hashPassword(input.password);
      await repo.registerPendingUser(db, {
        email,
        displayName: input.displayName,
        passwordHash,
        note: input.note ? input.note : null,
      });
      return REGISTER_RESPONSE;
    },

    async logout(auth: AuthInfo) {
      if (auth.sessionId) await repo.revokeWebSession(db, auth.sessionId);
    },

    /** Şifreyi değiştirir; mevcut oturum dışındaki tüm web oturumları iptal edilir. */
    async changePassword(auth: AuthInfo, input: ChangePasswordInput, meta: ClientMeta) {
      if (passwordIp.hit(meta.ip) || passwordUser.isBlocked(auth.user.id)) throw rateLimited();
      const creds = await repo.findUserCredentials(db, { id: auth.user.id });
      const ok = await verifyPassword(input.currentPassword, creds?.passwordHash ?? (await dummyPasswordHash()));
      if (!creds?.passwordHash || !ok) {
        passwordUser.fail(auth.user.id);
        throw new BadRequest("Mevcut şifre hatalı");
      }
      passwordUser.reset(auth.user.id);
      await repo.setUserPassword(db, auth.user.id, await hashPassword(input.newPassword));
      await repo.revokeUserWebSessions(db, auth.user.id, auth.sessionId);
    },

    async getInvitation(token: string, meta: ClientMeta) {
      if (invitationIp.hit(meta.ip)) throw rateLimited();
      const inv = await findUsableInvitation(token);
      return { email: inv.email, displayName: inv.displayName, kind: inv.kind, expiresAt: inv.expiresAt };
    },

    async acceptInvitation(token: string, input: AcceptInvitationInput, meta: ClientMeta) {
      if (invitationIp.hit(meta.ip)) throw rateLimited();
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
        // Şifre sıfırlama: hesabın ele geçirilmiş olabileceği varsayılır; tüm web oturumları,
        // API anahtarları ve MCP OAuth izinleri iptal edilir.
        await revokeUserAccess(db, user.id, { webSessions: true, apiKeys: true, oauth: true });
      }
      user = await repo.touchUserLogin(db, user.id);
      return { user, token: await startSession(user.id, meta) };
    },
  };
}
