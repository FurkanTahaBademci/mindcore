import {
  assertOrgAdmin,
  assertOrgMember,
  assertTeamManager,
  Conflict,
  Forbidden,
  NotFound,
  type AccessContext,
  type OrgRole,
} from "@mindcore/core";
import * as repo from "@mindcore/db";
import type { Deps } from "../../deps.ts";

const ONLY_OWNER = "Sahip rolünü yalnızca bir sahip verebilir veya değiştirebilir";

/** Kilitli güncel rollere bakar; istek başında okunan AccessContext bu arada eskimiş olabilir. */
function actorRole(roles: ReadonlyMap<string, OrgRole>, userId: string): OrgRole {
  const role = roles.get(userId);
  if (!role) throw new Forbidden("Bu organizasyonun üyesi değilsiniz");
  return role;
}

const isLastOwner = (roles: ReadonlyMap<string, OrgRole>, userId: string) =>
  roles.get(userId) === "owner" && [...roles.values()].filter((r) => r === "owner").length === 1;

/** Üye ve ekip yönetimi (docs/TEAMS.md). Üye/ekip ekleme uçları identity modülündedir. */
export function teamsService({ db }: Deps) {
  /** Ekibi, yalnızca organizasyonunun üyelerine gösterir; diğerleri için "yok" ile aynıdır. */
  async function visibleTeam(ctx: AccessContext, teamId: string): Promise<repo.Team> {
    const team = await repo.getTeam(db, teamId);
    if (!team || !ctx.orgs.has(team.orgId)) throw new NotFound("Ekip bulunamadı");
    return team;
  }

  return {
    async renameOrg(ctx: AccessContext, orgId: string, name: string) {
      assertOrgAdmin(ctx, orgId);
      const org = await repo.renameOrg(db, orgId, name);
      if (!org) throw new NotFound("Organizasyon bulunamadı");
      return { ...org, role: ctx.orgs.get(orgId) };
    },

    async updateMemberRole(ctx: AccessContext, orgId: string, userId: string, role: OrgRole) {
      assertOrgAdmin(ctx, orgId);
      return repo.withLockedOrgMembers(db, orgId, async (members) => {
        const actor = actorRole(members.roles, ctx.userId);
        if (actor === "member") throw new Forbidden("Organizasyon yöneticisi olmanız gerekiyor");
        const current = members.roles.get(userId);
        if (!current) throw new NotFound("Üye bulunamadı");
        if (actor !== "owner" && (current === "owner" || role === "owner")) throw new Forbidden(ONLY_OWNER);
        if (role !== "owner" && isLastOwner(members.roles, userId)) {
          throw new Conflict("Organizasyonun tek sahibinin rolü değiştirilemez. Önce başka birini sahip yapın.");
        }
        await members.setRole(userId, role);
        return { userId, role };
      });
    },

    /** Yönetici başkasını çıkarır ya da üye kendisi ayrılır. */
    async removeMember(ctx: AccessContext, orgId: string, userId: string) {
      const self = userId === ctx.userId;
      if (self) assertOrgMember(ctx, orgId);
      else assertOrgAdmin(ctx, orgId);
      await repo.withLockedOrgMembers(db, orgId, async (members) => {
        const actor = actorRole(members.roles, ctx.userId);
        if (!self && actor === "member") throw new Forbidden("Organizasyon yöneticisi olmanız gerekiyor");
        const current = members.roles.get(userId);
        if (!current) throw new NotFound("Üye bulunamadı");
        if (!self && current === "owner" && actor !== "owner") {
          throw new Forbidden("Bir sahibi yalnızca başka bir sahip çıkarabilir");
        }
        if (isLastOwner(members.roles, userId)) {
          throw new Conflict("Organizasyonun tek sahibi ayrılamaz. Önce başka birini sahip yapın.");
        }
        await members.remove(userId);
      });
    },

    async listTeamMembers(ctx: AccessContext, teamId: string) {
      await visibleTeam(ctx, teamId);
      return repo.listTeamMembers(db, teamId);
    },

    async renameTeam(ctx: AccessContext, teamId: string, name: string) {
      const team = await visibleTeam(ctx, teamId);
      assertTeamManager(ctx, teamId, team.orgId);
      try {
        const renamed = await repo.renameTeam(db, teamId, name);
        if (!renamed) throw new NotFound("Ekip bulunamadı");
        return renamed;
      } catch (err) {
        if ((err as { code?: string }).code === "23505") throw new Conflict("Bu adda bir ekip zaten var");
        throw err;
      }
    },

    async removeTeamMember(ctx: AccessContext, teamId: string, userId: string) {
      const team = await visibleTeam(ctx, teamId);
      if (userId !== ctx.userId) assertTeamManager(ctx, teamId, team.orgId);
      if (!(await repo.removeTeamMember(db, teamId, userId))) throw new NotFound("Ekip üyesi bulunamadı");
    },

    async deleteTeam(ctx: AccessContext, teamId: string) {
      const team = await visibleTeam(ctx, teamId);
      assertOrgAdmin(ctx, team.orgId);
      if (!(await repo.deleteTeamKeepingMemories(db, teamId))) throw new NotFound("Ekip bulunamadı");
    },
  };
}
