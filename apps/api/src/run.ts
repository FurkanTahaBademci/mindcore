import { migrate, type Db } from "@mindcore/db";
import type { Config } from "./config.ts";
import { buildServer } from "./server.ts";
import { createEmbedder } from "./modules/embeddings/providers.ts";
import { EmbeddingWorker } from "./modules/embeddings/worker.ts";

/** Şemayı uygular, API'yi ve vektör işçisini başlatır (index.ts ve cli/local.ts ortak kullanır). */
export async function runServer(config: Config, db: Db) {
  await migrate(db);

  const embedder = createEmbedder(config.embedding);
  let worker: EmbeddingWorker | undefined;

  const app = await buildServer({
    db,
    config,
    embedder,
    onMemoriesAdded: () => worker?.kick(),
    onSearchDegraded: (err) => app.log.warn({ err }, "anlamsal arama başarısız, kelime aramasına düşüldü"),
  });

  if (embedder && config.embedding.worker) {
    worker = new EmbeddingWorker(db, embedder, app.log);
    worker.start();
    app.log.info({ model: embedder.id }, "vektör işçisi başladı");
  } else if (!embedder) {
    app.log.info("anlamsal arama kapalı (EMBEDDING_PROVIDER=none)");
  }

  await app.listen({ host: config.host, port: config.port });
  return {
    app,
    async stop() {
      await worker?.stop();
      await app.close();
      await db.end();
    },
  };
}
