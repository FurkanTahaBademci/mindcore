import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { RenameOrgInput, RenameTeamInput, UpdateOrgMemberInput } from "@mindcore/core";
import { requireSession } from "../../auth.ts";
import type { Deps } from "../../deps.ts";
import { IdParam, parse } from "../../lib/validate.ts";
import { teamsService } from "./service.ts";

const MemberParams = z.object({ id: z.uuid(), userId: z.uuid() });

/**
 * Üye ve ekip yönetimi (docs/TEAMS.md). Değiştiren uçlar yalnızca web oturumuyla çalışır:
 * sızan bir API anahtarı üyelikleri yönetemez (403 session_required).
 */
export const teamsModule =
  (deps: Deps): FastifyPluginAsync =>
  async (app) => {
    const svc = teamsService(deps);

    app.patch("/v1/orgs/:id", async (req) => {
      requireSession(req);
      return svc.renameOrg(req.auth.access, parse(IdParam, req.params).id, parse(RenameOrgInput, req.body).name);
    });
    app.patch("/v1/orgs/:id/members/:userId", async (req) => {
      requireSession(req);
      const { id, userId } = parse(MemberParams, req.params);
      return svc.updateMemberRole(req.auth.access, id, userId, parse(UpdateOrgMemberInput, req.body).role);
    });
    app.delete("/v1/orgs/:id/members/:userId", async (req, reply) => {
      requireSession(req);
      const { id, userId } = parse(MemberParams, req.params);
      await svc.removeMember(req.auth.access, id, userId);
      return reply.status(204).send();
    });

    app.get("/v1/teams/:id/members", (req) => svc.listTeamMembers(req.auth.access, parse(IdParam, req.params).id));
    app.patch("/v1/teams/:id", async (req) => {
      requireSession(req);
      return svc.renameTeam(req.auth.access, parse(IdParam, req.params).id, parse(RenameTeamInput, req.body).name);
    });
    app.delete("/v1/teams/:id/members/:userId", async (req, reply) => {
      requireSession(req);
      const { id, userId } = parse(MemberParams, req.params);
      await svc.removeTeamMember(req.auth.access, id, userId);
      return reply.status(204).send();
    });
    app.delete("/v1/teams/:id", async (req, reply) => {
      requireSession(req);
      await svc.deleteTeam(req.auth.access, parse(IdParam, req.params).id);
      return reply.status(204).send();
    });
  };
