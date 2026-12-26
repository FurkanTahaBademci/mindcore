import type { FastifyPluginAsync } from "fastify";
import type { Readable } from "node:stream";
import { z } from "zod";
import { failInterruptedSnapshots } from "@mindcore/db";
import { IdParam, parse } from "../../lib/validate.ts";
import type { Deps } from "../../deps.ts";
import { codeGraphService } from "./service.ts";

/**
 * Kod grafiği uçları (oturum / API anahtarı; yükleme adresi oluşturma ayrıca mco_ kabul eder —
 * auth.ts). docs/CODE-GRAPH.md
 */
export const codeGraphModule =
  (deps: Deps): FastifyPluginAsync =>
  async (app) => {
    const svc = codeGraphService(deps);
    /** Kimin grafiği (paylaşılmış olmalı); verilmezse kendi grafiği, yoksa en yeni paylaşılan. */
    const owner = z.uuid().optional();
    // Önceki süreçte yarım kalan işler (sunucu yeniden başladı).
    await failInterruptedSnapshots(deps.db);

    app.post("/v1/projects/:id/graph/uploads", async (req, reply) =>
      reply.status(201).send(await svc.createUpload(req.auth.access, parse(IdParam, req.params).id)),
    );
    app.get("/v1/projects/:id/graph", (req) =>
      svc.summary(req.auth.access, parse(IdParam, req.params).id, parse(z.object({ owner }), req.query).owner),
    );
    app.patch("/v1/projects/:id/graph", (req) =>
      svc.setShared(req.auth.access, parse(IdParam, req.params).id, parse(z.object({ shared: z.boolean() }), req.body).shared),
    );
    app.delete("/v1/projects/:id/graph", async (req, reply) => {
      await svc.remove(req.auth.access, parse(IdParam, req.params).id);
      return reply.status(204).send();
    });
    app.get("/v1/projects/:id/graph/search", (req) => {
      const { id } = parse(IdParam, req.params);
      const q = parse(
        z.object({
          q: z.string().min(1).max(200),
          limit: z.coerce.number().int().min(1).max(100).default(25),
          kind: z.string().max(40).optional(),
          owner,
        }),
        req.query,
      );
      return svc.search(req.auth.access, id, q.q, q.limit, q.kind, q.owner);
    });
    app.get("/v1/projects/:id/graph/map", (req) => {
      const { id } = parse(IdParam, req.params);
      const q = parse(
        z.object({
          limit: z.coerce.number().int().min(1).max(400).default(200),
          community: z.coerce.number().int().min(-2147483648).max(2147483647).optional(),
          owner,
        }),
        req.query,
      );
      return svc.map(req.auth.access, id, q);
    });
    app.get("/v1/projects/:id/graph/nodes/:nodeId", (req) => {
      const p = parse(z.object({ id: z.uuid(), nodeId: z.string().min(1).max(2000) }), req.params);
      const q = parse(z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), owner }), req.query);
      return svc.nodeDetail(req.auth.access, p.id, p.nodeId, q.limit, q.owner);
    });
    app.get("/v1/projects/:id/code/file", (req) => {
      const { id } = parse(IdParam, req.params);
      const q = parse(
        z.object({
          path: z.string().min(1).max(2000),
          from: z.coerce.number().int().min(1).optional(),
          to: z.coerce.number().int().min(1).optional(),
          owner,
        }),
        req.query,
      );
      return svc.readFile(req.auth.access, id, q.path, q.from, q.to, q.owner);
    });
    app.get("/v1/projects/:id/code/search", (req) => {
      const { id } = parse(IdParam, req.params);
      const q = parse(
        z.object({
          q: z.string().min(1).max(500),
          regex: z.enum(["0", "1", "true", "false"]).optional(),
          case: z.enum(["0", "1", "true", "false"]).optional(),
          path: z.string().max(1000).optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
          owner,
        }),
        req.query,
      );
      const on = (v?: string) => v === "1" || v === "true";
      return svc.grep(req.auth.access, id, {
        pattern: q.q,
        regex: on(q.regex),
        caseSensitive: on(q.case),
        path: q.path,
        limit: q.limit,
        owner: q.owner,
      });
    });
  };

const TokenParam = z.object({ token: z.string().min(10).max(200) });

/**
 * Kimliksiz (adresteki tek kullanımlık token ile) yükleme uçları. Gövde ayrıştırılmaz; ham akış
 * diske yazılır, sınır servis tarafından sayılır (413). Diğer uçların 10 MiB gövde sınırı burada yok.
 */
export const codeGraphUploadRoutes =
  (deps: Deps): FastifyPluginAsync =>
  async (app) => {
    const svc = codeGraphService(deps);
    app.removeAllContentTypeParsers();
    app.addContentTypeParser("*", (_req, payload, done) => done(null, payload));

    const put = (part: "graph" | "source") => async (req: import("fastify").FastifyRequest, reply: import("fastify").FastifyReply) => {
      const { token } = parse(TokenParam, req.params);
      const len = req.headers["content-length"];
      const commit = req.headers["x-mindcore-commit"];
      const body = (req.body as Readable | undefined) ?? req.raw;
      const res = await svc.receivePart(token, part, body, {
        contentLength: len !== undefined ? Number(len) : undefined,
        commitSha: typeof commit === "string" && commit.trim() ? commit.trim() : undefined,
      });
      return reply.status(200).send(res);
    };
    app.put("/v1/graph-uploads/:token/graph", put("graph"));
    app.put("/v1/graph-uploads/:token/source", put("source"));
    app.post("/v1/graph-uploads/:token/complete", async (req, reply) => {
      const { token } = parse(TokenParam, req.params);
      return reply.status(202).send(await svc.complete(token, req.log));
    });
    app.get("/v1/graph-uploads/:token", (req) => svc.uploadStatus(parse(TokenParam, req.params).token));
  };
