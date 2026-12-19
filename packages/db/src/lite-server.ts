/**
 * Docker olmadan geliştirme için gömülü PostgreSQL (PGlite, WASM) sunucusu.
 * Postgres bağlantı protokolünü konuşur; uygulama normal DATABASE_URL ile bağlanır.
 *
 *   npm run db:lite              # 127.0.0.1:5432, veri .pglite/ klasöründe
 *
 * Not: Tek bir Postgres oturumu paylaşıldığı için API'yi PG_POOL_MAX=1 ile çalıştırın.
 * Üretim için değildir.
 */
import { PGlite } from "@electric-sql/pglite";
import { citext } from "@electric-sql/pglite/contrib/citext";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { vector } from "@electric-sql/pglite-pgvector";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";

export async function startLiteServer(opts: { port: number; dataDir?: string }) {
  const db = await PGlite.create(opts.dataDir, { extensions: { citext, vector, pg_trgm } });
  const server = new PGLiteSocketServer({ db, port: opts.port, host: "127.0.0.1" });
  await server.start();
  return {
    url: `postgres://postgres@127.0.0.1:${opts.port}/postgres`,
    async stop() {
      await server.stop();
      await db.close();
    },
  };
}
