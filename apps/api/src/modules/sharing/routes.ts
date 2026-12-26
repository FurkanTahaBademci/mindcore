import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { AddCommentInput, ShareMemoryInput } from "@mindcore/core";
import { IdParam, parse } from "../../lib/validate.ts";
import type { Deps } from "../../deps.ts";
import { sharingService } from "./service.ts";

const CommentParams = z.object({ id: z.uuid(), commentId: z.uuid() });

export const sharingModule =
  (deps: Deps): FastifyPluginAsync =>
  async (app) => {
    const svc = sharingService(deps);

    app.patch("/v1/memories/:id/sharing", (req) =>
      svc.share(req.auth.access, parse(IdParam, req.params).id, parse(ShareMemoryInput, req.body)),
    );

    app.get("/v1/memories/:id/comments", (req) =>
      svc.listComments(req.auth.access, parse(IdParam, req.params).id),
    );
    app.post("/v1/memories/:id/comments", async (req, reply) => {
      const { id } = parse(IdParam, req.params);
      const { content } = parse(AddCommentInput, req.body);
      return reply.status(201).send(await svc.addComment(req.auth.access, id, content));
    });
    app.delete("/v1/memories/:id/comments/:commentId", async (req, reply) => {
      const { id, commentId } = parse(CommentParams, req.params);
      await svc.removeComment(req.auth.access, id, commentId);
      return reply.status(204).send();
    });
  };
