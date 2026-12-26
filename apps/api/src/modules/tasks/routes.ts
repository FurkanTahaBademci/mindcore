import type { FastifyPluginAsync } from "fastify";
import { ClaimTaskInput, CreateTaskInput, ListTasksQuery, UpdateTaskInput } from "@mindcore/core";
import { IdParam, parse } from "../../lib/validate.ts";
import type { Deps } from "../../deps.ts";
import { tasksService } from "./service.ts";

/** Projenin ortak görev listesi (docs/TASKS.md). */
export const tasksModule =
  (deps: Deps): FastifyPluginAsync =>
  async (app) => {
    const svc = tasksService(deps);
    const id = (params: unknown) => parse(IdParam, params).id;

    app.get("/v1/projects/:id/tasks", (req) =>
      svc.list(req.auth.access, id(req.params), parse(ListTasksQuery, req.query)),
    );
    app.post("/v1/projects/:id/tasks", async (req, reply) =>
      reply.status(201).send(await svc.create(req.auth.access, id(req.params), parse(CreateTaskInput, req.body))),
    );
    app.patch("/v1/tasks/:id", (req) => svc.update(req.auth.access, id(req.params), parse(UpdateTaskInput, req.body)));
    app.post("/v1/tasks/:id/claim", (req) =>
      svc.claim(req.auth.access, id(req.params), parse(ClaimTaskInput, req.body ?? {})),
    );
    app.post("/v1/tasks/:id/release", (req) => svc.release(req.auth.access, id(req.params)));
    app.delete("/v1/tasks/:id", async (req, reply) => {
      await svc.remove(req.auth.access, id(req.params));
      return reply.status(204).send();
    });
  };
