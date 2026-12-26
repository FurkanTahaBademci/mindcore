import {
  assertOrgAdmin,
  assertOrgMember,
  assertTeamManager,
  BadRequest,
  Conflict,
  Forbidden,
  NotFound,
  type AccessContext,
  type AddOrgMemberInput,
  type AddTeamMemberInput,
  type CreateOrgInput,
  type CreateTeamInput,
  type UpdateMeInput,
} from "@mindcore/core";
import * as repo from "@mindcore/db";
import type { Db } from "@mindcore/db";
import { generateApiKey } from "../../lib/api-keys.ts";
import type { Deps } from "../../deps.ts";

/** Kullanıcıya kişisel çalışma alanı açar (CLI create-user ve davet kabulü aynı kuralı kullanır). */
export function createPersonalOrg(db: Db, user: repo.User) {
  const base = user.email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9-]/g, "-");
  return repo.createOrg(db, user.id, `${user.displayName} (kişisel)`, `${base}-${user.id.slice(0, 6)}`);
}

export function identityService({ db }: Deps) {
  async function me(user: repo.User, ctx: AccessContext) {
    const orgs = await repo.listOrgsForUser(db, user.id);
    const teams = [...ctx.teams].map(([id, t]) => ({ id, ...t }));
    return { user, orgs, teams };
  }

  return {
    me,

    /** Kişinin kendi görünen adı; yanıt GET /v1/me ile aynı biçimdedir. */
    async updateMe(ctx: AccessContext, input: UpdateMeInput) {
      const user = await repo.updateUser(db, ctx.userId, { displayName: input.displayName });
      if (!user) throw new NotFound("Kullanıcı bulunamadı");
      return me(user, ctx);
    },

    createOrg: (ctx: AccessContext, input: CreateOrgInput) =>
      repo.createOrg(db, ctx.userId, input.name, input.slug),

    async listMembers(ctx: AccessContext, orgId: string) {
      assertOrgMember(ctx, orgId);
      return repo.listOrgMembers(db, orgId);
    },

    /**
     * Üye EKLEMEZ, davet açar: kişi panelde kabul edene kadar üye olmaz ve hiçbir şey görmez.
     * Kullanıcı önceden kayıtlı ve etkin olmalı; yeni kişiler yönetim panelinden davet edilir.
     */
    async inviteMember(ctx: AccessContext, orgId: string, input: AddOrgMemberInput) {
      assertOrgAdmin(ctx, orgId);
      if (input.role === "owner" && ctx.orgs.get(orgId) !== "owner") {
        throw new Forbidden("Yalnızca owner başka bir owner atayabilir");
      }
      // Yanıt "böyle kullanıcı yok" ile "eklenemez" durumlarını ayırmaz (e-posta keşfine karşı);
      // yalnızca etkin hesaplar davet edilebilir.
      const user = await repo.findUserByEmail(db, input.email);
      if (!user || user.status !== "active") throw new NotFound("Kullanıcı davet edilemedi");
      // Var olan üyenin rolü buradan değişmez: yoksa yönetici, sahibi "ekleyerek" düşürebilirdi.
      if (await repo.isOrgMember(db, orgId, user.id)) throw new Conflict("Bu kişi zaten üye");
      const id = await repo.createOrgInvite(db, { orgId, userId: user.id, role: input.role, invitedBy: ctx.userId });
      if (!id) throw new Conflict("Bu kişinin yanıt bekleyen bir daveti var");
      return { id, status: "invited" as const, role: input.role };
    },

    async listOrgInvites(ctx: AccessContext, orgId: string) {
      assertOrgAdmin(ctx, orgId);
      return repo.listOrgInvites(db, orgId);
    },

    async cancelInvite(ctx: AccessContext, orgId: string, inviteId: string) {
      assertOrgAdmin(ctx, orgId);
      if (!(await repo.cancelOrgInvite(db, orgId, inviteId))) throw new NotFound("Davet bulunamadı");
    },

    myInvites: (ctx: AccessContext) => repo.listInvitesForUser(db, ctx.userId),

    async acceptInvite(ctx: AccessContext, inviteId: string) {
      const joined = await repo.acceptOrgInvite(db, ctx.userId, inviteId);
      if (!joined) throw new NotFound("Davet bulunamadı");
      if (joined === "invalid") throw new Conflict("Bu davet artık geçerli değil. Yöneticiden yeni davet isteyin.");
      return joined;
    },

    async declineInvite(ctx: AccessContext, inviteId: string) {
      if (!(await repo.declineOrgInvite(db, ctx.userId, inviteId))) throw new NotFound("Davet bulunamadı");
    },

    async listTeams(ctx: AccessContext, orgId: string) {
      assertOrgMember(ctx, orgId);
      return repo.listTeams(db, orgId);
    },

    async createTeam(ctx: AccessContext, input: CreateTeamInput) {
      assertOrgAdmin(ctx, input.orgId);
      return repo.createTeam(db, input.orgId, input.name, ctx.userId);
    },

    async addTeamMember(ctx: AccessContext, teamId: string, input: AddTeamMemberInput) {
      const team = await repo.getTeam(db, teamId);
      if (!team || !ctx.orgs.has(team.orgId)) throw new NotFound("Ekip bulunamadı");
      assertTeamManager(ctx, teamId, team.orgId);
      if (!(await repo.isOrgMember(db, team.orgId, input.userId))) {
        throw new BadRequest("Kullanıcı önce organizasyona eklenmeli");
      }
      await repo.upsertTeamMember(db, teamId, input.userId, input.role);
      return { teamId, userId: input.userId, role: input.role };
    },

    listApiKeys: (ctx: AccessContext) => repo.listApiKeys(db, ctx.userId),

    async createApiKey(ctx: AccessContext, name: string) {
      const key = generateApiKey();
      const { id } = await repo.insertApiKey(db, ctx.userId, name, key.prefix, key.hash);
      return { id, name, key: key.plaintext, note: "Bu anahtar yalnızca şimdi gösterilir." };
    },

    async revokeApiKey(ctx: AccessContext, keyId: string) {
      if (!(await repo.revokeApiKey(db, ctx.userId, keyId))) throw new NotFound("Anahtar bulunamadı");
    },
  };
}
