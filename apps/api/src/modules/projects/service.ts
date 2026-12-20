import { assertOrgMember, BadRequest, Conflict, NotFound, type AccessContext, type CreateProjectInput } from "@mindcore/core";
import * as repo from "@mindcore/db";
import type { Deps } from "../../deps.ts";

export function projectsService({ db }: Deps) {
  return {
    async create(ctx: AccessContext, input: CreateProjectInput) {
      assertOrgMember(ctx, input.orgId);
      if (input.teamId) {
        const team = await repo.getTeam(db, input.teamId);
        if (team?.orgId !== input.orgId) throw new BadRequest("Ekip bu organizasyona ait değil");
      }
      if (await repo.findProjectBySlug(db, input.orgId, input.slug)) {
        throw new Conflict(`Bu organizasyonda '${input.slug}' slug'ı ile proje zaten var`);
      }
      try {
        return await repo.createProject(db, { ...input, createdBy: ctx.userId });
      } catch (err) {
        if ((err as { code?: string }).code === "23505") {
          throw new Conflict(`Bu organizasyonda '${input.slug}' slug'ı ile proje zaten var`);
        }
        throw err;
      }
    },

    list(ctx: AccessContext, orgId?: string) {
      if (orgId) assertOrgMember(ctx, orgId);
      return repo.listProjects(db, orgId ? [orgId] : [...ctx.orgs.keys()]);
    },

    /** Proje, kullanıcının üyesi olduğu bir org'a ait olmalı; değilse varlığı da açığa çıkarılmaz. */
    async getAccessible(ctx: AccessContext, id: string) {
      const project = await repo.getProject(db, id);
      if (!project || !ctx.orgs.has(project.orgId)) throw new NotFound("Proje bulunamadı");
      return project;
    },
  };
}
