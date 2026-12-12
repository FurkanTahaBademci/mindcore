import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { ContextInput, IngestBatchInput, SearchInput } from "@mindcore/core";
import { IdParam, parse } from "../../lib/validate.ts";
import type { Deps } from "../../deps.ts";
import { memoryService } from "./service.ts";

export const memoryModule =
  (deps: Deps): FastifyPluginAsync =>
  async (app) => {
    const svc = memoryService(deps);

    app.post("/v1/memories/batch", async (req, reply) =>
      reply.status(201).send(await svc.ingest(req.auth.access, parse(IngestBatchInput, req.body))),
    );
    app.post("/v1/memories/search", (req) => svc.search(req.auth.access, parse(SearchInput, req.body)));
    app.get("/v1/memories", (req) => {
      const q = parse(
        z.object({
          orgId: z.uuid().optional(),
          projectId: z.uuid().optional(),
          limit: z.coerce.number().int().min(1).max(100).default(20),
        }),
        req.query,
      );
      return svc.recent(req.auth.access, q);
    });
    app.get("/v1/memories/:id", (req) => svc.get(req.auth.access, parse(IdParam, req.params).id));
    app.delete("/v1/memories/:id", async (req, reply) => {
      await svc.remove(req.auth.access, parse(IdParam, req.params).id);
      return reply.status(204).send();
    });

    app.post("/v1/context", (req) => svc.context(req.auth.access, parse(ContextInput, req.body), "api"));
    app.get("/v1/stats/retrieval", (req) => svc.stats(req.auth.access));
  };
