import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { AddOrgMemberInput, AddTeamMemberInput, CreateOrgInput, CreateTeamInput, UpdateMeInput } from "@mindcore/core";
import { IdParam, parse } from "../../lib/validate.ts";
import { requireSession } from "../../auth.ts";
import type { Deps } from "../../deps.ts";
import { identityService } from "./service.ts";

const InviteParams = z.object({ id: z.uuid(), inviteId: z.uuid() });

export const identityModule =
  (deps: Deps): FastifyPluginAsync =>
  async (app) => {
    const svc = identityService(deps);

    app.get("/v1/me", (req) => svc.me(req.auth.user, req.auth.access));
    // Hesap değişikliği yalnızca web oturumuyla (403 session_required); kişi yalnızca kendi kaydını değiştirir.
    app.patch("/v1/me", { bodyLimit: 16 * 1024 }, async (req) => {
      requireSession(req);
      return svc.updateMe(req.auth.access, parse(UpdateMeInput, req.body));
    });

    app.post("/v1/orgs", async (req, reply) =>
      reply.status(201).send(await svc.createOrg(req.auth.access, parse(CreateOrgInput, req.body))),
    );
    app.get("/v1/orgs/:id/members", (req) => svc.listMembers(req.auth.access, parse(IdParam, req.params).id));
    // Davet ve yanıtı yalnızca web oturumuyla: sızan bir API anahtarı ne birini içeri alabilir
    // ne de sahibinin yerine bir organizasyona katılabilir (403 session_required).
    app.post("/v1/orgs/:id/members", async (req) => {
      requireSession(req);
      return svc.inviteMember(req.auth.access, parse(IdParam, req.params).id, parse(AddOrgMemberInput, req.body));
    });
    app.get("/v1/orgs/:id/invites", (req) => svc.listOrgInvites(req.auth.access, parse(IdParam, req.params).id));
    app.delete("/v1/orgs/:id/invites/:inviteId", async (req, reply) => {
      requireSession(req);
      const { id, inviteId } = parse(InviteParams, req.params);
      await svc.cancelInvite(req.auth.access, id, inviteId);
      return reply.status(204).send();
    });
    app.get("/v1/me/invites", (req) => svc.myInvites(req.auth.access));
    app.post("/v1/me/invites/:id/accept", async (req) => {
      requireSession(req);
      return svc.acceptInvite(req.auth.access, parse(IdParam, req.params).id);
    });
    app.delete("/v1/me/invites/:id", async (req, reply) => {
      requireSession(req);
      await svc.declineInvite(req.auth.access, parse(IdParam, req.params).id);
      return reply.status(204).send();
    });
    app.get("/v1/orgs/:id/teams", (req) => svc.listTeams(req.auth.access, parse(IdParam, req.params).id));

    app.post("/v1/teams", async (req, reply) =>
      reply.status(201).send(await svc.createTeam(req.auth.access, parse(CreateTeamInput, req.body))),
    );
    app.post("/v1/teams/:id/members", (req) =>
      svc.addTeamMember(req.auth.access, parse(IdParam, req.params).id, parse(AddTeamMemberInput, req.body)),
    );

    app.get("/v1/api-keys", (req) => svc.listApiKeys(req.auth.access));
    // Anahtar oluşturma/iptal yalnızca web oturumuyla: sızan bir anahtar kendini çoğaltamaz
    // ya da sahibinin diğer anahtarlarını iptal edemez (403 session_required).
    app.post("/v1/api-keys", async (req, reply) => {
      requireSession(req);
      const { name } = parse(z.object({ name: z.string().min(1).max(100) }), req.body);
      return reply.status(201).send(await svc.createApiKey(req.auth.access, name));
    });
    app.delete("/v1/api-keys/:id", async (req, reply) => {
      requireSession(req);
      await svc.revokeApiKey(req.auth.access, parse(IdParam, req.params).id);
      return reply.status(204).send();
    });
  };
