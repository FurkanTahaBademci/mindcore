import { createPool, migrate } from "@mindcore/db";
import { loadConfig } from "./config.ts";
import { buildServer } from "./server.ts";
import { createEmbedder } from "./modules/embeddings/providers.ts";
import { EmbeddingWorker } from "./modules/embeddings/worker.ts";

const config = loadConfig();
const db = createPool(config.databaseUrl);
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

const shutdown = async () => {
  await worker?.stop();
  await app.close();
  await db.end();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ host: config.host, port: config.port });
