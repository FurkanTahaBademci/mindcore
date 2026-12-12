import { startLiteServer } from "./lite-server.ts";

const port = Number(process.env.PGLITE_PORT ?? 5432);
const lite = await startLiteServer({ port, dataDir: process.env.PGLITE_DIR ?? "../../.pglite" });
console.log(`PGlite hazır: DATABASE_URL=${lite.url}  (API için PG_POOL_MAX=1)`);

const stop = async () => {
  await lite.stop();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
