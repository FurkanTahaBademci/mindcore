import {
  AppError,
  assertOrgAdmin,
  BadRequest,
  Forbidden,
  NotFound,
  type AdminUpdateUserInput,
  type CreateInvitationInput,
} from "@mindcore/core";
import * as repo from "@mindcore/db";
import type { AuthInfo } from "../../auth.ts";
import type { Deps } from "../../deps.ts";
import { revokeUserAccess } from "../../lib/revoke-access.ts";
import { inviteUser, issueResetLink } from "../auth/invitations.ts";
import { createPersonalOrg } from "../identity/service.ts";

/** Bağlantı listesi sayfa boyutu. */
export const CONNECTIONS_PAGE_SIZE = 100;

/** Yönlendirme adresinin gösterilecek "ana bilgisayarı": https/http için host, özel şema için "şema:". */
function uriHost(uri: string): string {
  try {
    const u = new URL(uri);
    return u.host || u.protocol;
  } catch {
    return uri;
  }
}

const encodeCursor = (c: { createdAt: Date; grantId: string }) =>
  Buffer.from(`${c.createdAt.toISOString()}|${c.grantId}`).toString("base64url");

function decodeCursor(cursor: string): { createdAt: Date; id: string } {
  const [ts, id] = Buffer.from(cursor, "base64url").toString("utf8").split("|");
  const createdAt = new Date(ts ?? "");
  if (!id || !/^[0-9a-f-]{36}$/i.test(id) || Number.isNaN(createdAt.getTime())) {
    throw new BadRequest("Geçersiz sayfa imleci (cursor)");
  }
  return { createdAt, id };
}

const lastAdmin = () => new AppError(409, "last_admin", "Sistemde en az bir etkin yönetici kalmalı");

/** Platform yönetimi: org rollerinden bağımsız, yalnızca isAdmin kullanıcılar. */
export function adminService({ db, config }: Deps) {
  const assertAdmin = (actor: repo.User) => {
    if (!actor.isAdmin) throw new Forbidden("Bu işlem için platform yöneticisi olmalısınız");
  };

  return {
    async stats(actor: repo.User) {
      assertAdmin(actor);
      return repo.platformStats(db);
    },

    async listUsers(actor: repo.User) {
      assertAdmin(actor);
      return { users: await repo.listUsersWithCounts(db) };
    },

    /**
     * Kimin neyi bağladığı: etkin MCP OAuth izinleri (sayfalı) ve eski API anahtarları (ilk sayfada).
     * Belirteç değerleri ve özetleri hiç dönmez.
     */
    async listConnections(actor: repo.User, q: { userId?: string; clientQuery?: string; cursor?: string }) {
      assertAdmin(actor);
      const after = q.cursor ? decodeCursor(q.cursor) : undefined;
      const rows = await repo.listAdminConnections(db, {
        userId: q.userId,
        clientQuery: q.clientQuery,
        limit: CONNECTIONS_PAGE_SIZE + 1,
        after,
      });
      const page = rows.slice(0, CONNECTIONS_PAGE_SIZE);
      const last = page[page.length - 1];
      const connections = page.map((g) => {
        const redirectHosts = [...new Set(g.client.redirectUris.map(uriHost))];
        return {
          grantId: g.grantId,
          user: g.user,
          client: {
            clientId: g.client.clientId,
            name: g.client.name,
            // CIMD istemcisi: client_id bir https adresi ve üst veri belgesi sunucuda doğrulandı.
            verified: g.client.kind === "cimd",
            kind: g.client.kind,
            redirectHost: redirectHosts[0] ?? null,
            redirectHosts,
            registeredAt: g.client.registeredAt,
          },
          scope: g.scope,
          createdAt: g.createdAt,
          lastUsedAt: g.lastUsedAt,
          refreshExpiresAt: g.refreshExpiresAt,
        };
      });
      return {
        connections,
        nextCursor:
          rows.length > CONNECTIONS_PAGE_SIZE && last ? encodeCursor({ createdAt: last.createdAt, grantId: last.grantId }) : null,
        // Eski API anahtarları yalnızca ilk sayfada (genelde azdır; üst sınır 500).
        apiKeys: after ? [] : await repo.listAdminApiKeys(db, { userId: q.userId, limit: 500 }),
      };
    },

    /** Herhangi bir kullanıcının uygulama bağlantısını (izin + tüm belirteçleri) keser. */
    async revokeConnection(actor: repo.User, grantId: string) {
      assertAdmin(actor);
      const grant = await repo.findActiveOAuthGrant(db, grantId);
      if (!grant) throw new NotFound("Etkin bağlantı bulunamadı");
      await repo.revokeOAuthGrant(db, grant.id);
      return grant;
    },

    async updateUser(actor: repo.User, userId: string, input: AdminUpdateUserInput) {
      assertAdmin(actor);
      const target = await repo.findUserById(db, userId);
      if (!target) throw new NotFound("Kullanıcı bulunamadı");
      if (input.status !== undefined && target.status === "invited") {
        throw new BadRequest("Davet bekleyen hesabın durumu değiştirilemez; gerekirse daveti geri alın");
      }
      // Başvurular yalnızca onay/ret uçlarıyla sonuçlanır (onayda kişisel çalışma alanı açılır).
      if (input.status !== undefined && (target.status === "pending" || target.status === "rejected")) {
        throw new BadRequest("Kayıt başvurusu bu yolla değiştirilemez; Onay bekleyenler bölümünden onaylayın ya da reddedin");
      }
      // Etkin admin sayısını sıfıra düşürecek değişiklik reddedilir.
      const losesAdmin =
        target.isAdmin && target.status === "active" && (input.isAdmin === false || input.status === "suspended");
      if (losesAdmin && (await repo.countActiveAdmins(db)) <= 1) throw lastAdmin();
      if (target.id === actor.id && (input.isAdmin === false || input.status === "suspended")) {
        throw new AppError(400, "self_action", "Kendi hesabınızı askıya alamaz ya da yönetici yetkinizi kaldıramazsınız");
      }
      // Yukarıdaki kontrol hızlı yol; asıl koruma kilitli transaction'da yeniden yapılır (yarış durumu).
      const user = await repo.updateUserKeepingAdmin(db, userId, input);
      if (user === "last_admin") throw lastAdmin();
      if (!user) throw new NotFound("Kullanıcı bulunamadı");
      // Askıya alma: tüm web oturumları ve MCP OAuth izinleri hemen iptal edilir. API anahtarları
      // korunur (auth kancası askıdaki hesabı zaten 403 account_suspended ile reddeder).
      if (input.status === "suspended") await revokeUserAccess(db, userId, { webSessions: true, oauth: true });
      return { user };
    },

    async createInvitation({ user: actor, access }: AuthInfo, input: CreateInvitationInput) {
      assertAdmin(actor);
      // Davetliyi bir org'a katmak o org'un yönetimi demektir: platform admini olmak yetmez,
      // org'da owner/admin olmak gerekir (yoksa 403 forbidden).
      if (input.orgId) assertOrgAdmin(access, input.orgId);
      const { invitation, url } = await inviteUser(db, config.publicUrl, { ...input, invitedBy: actor.id });
      return {
        invitation: { id: invitation.id, email: invitation.email, kind: invitation.kind, expiresAt: invitation.expiresAt },
        url,
      };
    },

    async listInvitations(actor: repo.User) {
      assertAdmin(actor);
      return { invitations: await repo.listPendingInvitations(db) };
    },

    async revokeInvitation(actor: repo.User, id: string) {
      assertAdmin(actor);
      if (!(await repo.revokeInvitation(db, id))) throw new NotFound("Bekleyen davet bulunamadı");
    },

    async listRegistrations(actor: repo.User) {
      assertAdmin(actor);
      return { registrations: await repo.listPendingRegistrations(db) };
    },

    /**
     * Başvuruyu onaylar (pending ya da rejected → active). Kullanıcının kişisel çalışma alanı
     * onayda açılır (davet kabulüyle aynı kural); kullanıcı hemen giriş yapabilir.
     */
    async approveRegistration(actor: repo.User, userId: string) {
      assertAdmin(actor);
      const user = await repo.reviewRegistration(db, userId, "approve", actor.id);
      if (!user) throw new NotFound("Onaylanacak başvuru bulunamadı");
      if ((await repo.listOrgsForUser(db, user.id)).length === 0) await createPersonalOrg(db, user);
      return { user };
    },

    /** Başvuruyu reddeder (pending → rejected). Satır silinmez; kişi yeniden başvurabilir. */
    async rejectRegistration(actor: repo.User, userId: string) {
      assertAdmin(actor);
      const user = await repo.reviewRegistration(db, userId, "reject", actor.id);
      if (!user) throw new NotFound("Bekleyen başvuru bulunamadı");
      return { user };
    },

    async resetLink(actor: repo.User, userId: string) {
      assertAdmin(actor);
      const target = await repo.findUserById(db, userId);
      if (!target) throw new NotFound("Kullanıcı bulunamadı");
      // Bir admin başka bir adminin hesabını sıfırlama bağlantısıyla ele geçiremesin.
      if (target.isAdmin && target.id !== actor.id) {
        throw new Forbidden(
          "Başka bir yöneticinin şifre sıfırlama bağlantısı panelden üretilemez; sunucuda 'mindcore-admin invite-link' komutunu kullanın",
        );
      }
      const { invitation, url } = await issueResetLink(db, config.publicUrl, target, actor.id);
      return { url, expiresAt: invitation.expiresAt };
    },
  };
}
