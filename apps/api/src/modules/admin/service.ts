import {
  AppError,
  BadRequest,
  Forbidden,
  NotFound,
  type AdminUpdateUserInput,
  type CreateInvitationInput,
} from "@mindcore/core";
import * as repo from "@mindcore/db";
import type { Deps } from "../../deps.ts";
import { inviteUser, issueResetLink } from "../auth/invitations.ts";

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

    async updateUser(actor: repo.User, userId: string, input: AdminUpdateUserInput) {
      assertAdmin(actor);
      const target = await repo.findUserById(db, userId);
      if (!target) throw new NotFound("Kullanıcı bulunamadı");
      if (input.status !== undefined && target.status === "invited") {
        throw new BadRequest("Davet bekleyen hesabın durumu değiştirilemez; gerekirse daveti geri alın");
      }
      // Etkin admin sayısını sıfıra düşürecek değişiklik reddedilir.
      const losesAdmin =
        target.isAdmin && target.status === "active" && (input.isAdmin === false || input.status === "suspended");
      if (losesAdmin && (await repo.countActiveAdmins(db)) <= 1) {
        throw new AppError(409, "last_admin", "Sistemde en az bir etkin yönetici kalmalı");
      }
      if (target.id === actor.id && (input.isAdmin === false || input.status === "suspended")) {
        throw new AppError(400, "self_action", "Kendi hesabınızı askıya alamaz ya da yönetici yetkinizi kaldıramazsınız");
      }
      // Askıya alma oturumları silmez: auth kancası her istekte durumu kontrol eder (403 account_suspended).
      return { user: (await repo.updateUser(db, userId, input))! };
    },

    async createInvitation(actor: repo.User, input: CreateInvitationInput) {
      assertAdmin(actor);
      if (input.orgId && !(await repo.getOrg(db, input.orgId))) throw new NotFound("Organizasyon bulunamadı");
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

    async resetLink(actor: repo.User, userId: string) {
      assertAdmin(actor);
      const target = await repo.findUserById(db, userId);
      if (!target) throw new NotFound("Kullanıcı bulunamadı");
      const { invitation, url } = await issueResetLink(db, config.publicUrl, target, actor.id);
      return { url, expiresAt: invitation.expiresAt };
    },
  };
}
