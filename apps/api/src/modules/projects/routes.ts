import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { CreateProjectInput } from "@mindcore/core";
import { IdParam, parse } from "../../lib/validate.ts";
import type { Deps } from "../../deps.ts";
import { projectsService } from "./service.ts";

export const projectsModule =
  (deps: Deps): FastifyPluginAsync =>
  async (app) => {
    const svc = projectsService(deps);

    app.get("/v1/projects", (req) => {
      const { orgId } = parse(z.object({ orgId: z.uuid().optional() }), req.query);
      return svc.list(req.auth.access, orgId);
    });
    app.post("/v1/projects", async (req, reply) =>
      reply.status(201).send(await svc.create(req.auth.access, parse(CreateProjectInput, req.body))),
    );
    app.get("/v1/projects/:id", (req) => svc.getAccessible(req.auth.access, parse(IdParam, req.params).id));
  };
