import type { OrgRole, Scope, TeamRole } from "./schemas.ts";
import { Forbidden } from "./errors.ts";

/**
 * Bir isteği yapan kullanıcının yetki bilgisi. Kimlik doğrulamada bir kez
 * oluşturulur ve tüm servis çağrılarına aktarılır; servisler yetki
 * kararlarını yalnızca bundan verir.
 */
export interface AccessContext {
  userId: string;
  orgs: ReadonlyMap<string, OrgRole>;
  teams: ReadonlyMap<string, { orgId: string; role: TeamRole }>;
}

export function assertOrgMember(ctx: AccessContext, orgId: string): OrgRole {
  const role = ctx.orgs.get(orgId);
  if (!role) throw new Forbidden("Bu organizasyonun üyesi değilsiniz");
  return role;
}

export function assertOrgAdmin(ctx: AccessContext, orgId: string): void {
  const role = assertOrgMember(ctx, orgId);
  if (role === "member") throw new Forbidden("Organizasyon yöneticisi olmanız gerekiyor");
}

export function assertTeamMember(ctx: AccessContext, teamId: string, orgId?: string): void {
  const team = ctx.teams.get(teamId);
  if (!team || (orgId && team.orgId !== orgId)) {
    throw new Forbidden("Bu ekibin üyesi değilsiniz");
  }
}

/** Takım yönetimi: org yöneticileri veya takımın maintainer'ları. */
export function assertTeamManager(ctx: AccessContext, teamId: string, orgId: string): void {
  const orgRole = ctx.orgs.get(orgId);
  if (orgRole === "owner" || orgRole === "admin") return;
  const team = ctx.teams.get(teamId);
  if (team?.orgId === orgId && team.role === "maintainer") return;
  throw new Forbidden("Bu ekibi yönetme yetkiniz yok");
}

/** Belirli bir kapsamda kayıt yazma yetkisi. */
export function assertCanWrite(
  ctx: AccessContext,
  orgId: string,
  scope: Scope,
  teamId?: string,
): void {
  assertOrgMember(ctx, orgId);
  if (scope === "team") {
    if (!teamId) throw new Forbidden("Ekip kapsamı için teamId gerekli");
    assertTeamMember(ctx, teamId, orgId);
  }
}
