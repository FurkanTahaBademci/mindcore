import type { FastifyPluginAsync } from "fastify";
import { AdminUpdateUserInput, CreateInvitationInput } from "@mindcore/core";
import { IdParam, parse } from "../../lib/validate.ts";
import { requireSession } from "../../auth.ts";
import type { Deps } from "../../deps.ts";
import { adminService } from "./service.ts";

/**
 * Platform yönetimi uçları. Yalnızca web oturumuyla (API anahtarı/MCP belirteciyle değil:
 * 403 session_required); yetki kontrolü serviste (isAdmin değilse 403 forbidden).
 */
export const adminModule =
  (deps: Deps): FastifyPluginAsync =>
  async (app) => {
    const svc = adminService(deps);
    app.addHook("preHandler", async (req) => requireSession(req));

    app.get("/v1/admin/stats", (req) => svc.stats(req.auth.user));
    app.get("/v1/admin/users", (req) => svc.listUsers(req.auth.user));
    app.patch("/v1/admin/users/:id", (req) =>
      svc.updateUser(req.auth.user, parse(IdParam, req.params).id, parse(AdminUpdateUserInput, req.body)),
    );
    app.post("/v1/admin/users/:id/reset-link", async (req, reply) =>
      reply.status(201).send(await svc.resetLink(req.auth.user, parse(IdParam, req.params).id)),
    );

    app.get("/v1/admin/registrations", (req) => svc.listRegistrations(req.auth.user));
    app.post("/v1/admin/registrations/:id/approve", (req) =>
      svc.approveRegistration(req.auth.user, parse(IdParam, req.params).id),
    );
    app.post("/v1/admin/registrations/:id/reject", (req) =>
      svc.rejectRegistration(req.auth.user, parse(IdParam, req.params).id),
    );

    app.post("/v1/admin/invitations", async (req, reply) =>
      reply.status(201).send(await svc.createInvitation(req.auth, parse(CreateInvitationInput, req.body))),
    );
    app.get("/v1/admin/invitations", (req) => svc.listInvitations(req.auth.user));
    app.delete("/v1/admin/invitations/:id", async (req, reply) => {
      await svc.revokeInvitation(req.auth.user, parse(IdParam, req.params).id);
      return reply.status(204).send();
    });
  };
