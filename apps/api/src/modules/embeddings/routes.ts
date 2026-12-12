import type { FastifyPluginAsync } from "fastify";
import { embeddingStatus } from "@mindcore/db";
import type { Deps } from "../../deps.ts";

export const embeddingsModule =
  (deps: Deps): FastifyPluginAsync =>
  async (app) => {
    /** Kullanıcının kendi kayıtlarının vektörleştirme durumu. */
    app.get("/v1/embeddings/status", async (req) => {
      if (!deps.embedder) return { enabled: false };
      return {
        enabled: true,
        model: deps.embedder.id,
        minSimilarity: deps.embedder.minSimilarity,
        ...(await embeddingStatus(deps.db, req.auth.user.id, deps.embedder.id)),
      };
    });
  };
