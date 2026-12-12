import { createPool, migrate } from "@mindcore/db";
import { loadConfig } from "./config.ts";
import { buildServer } from "./server.ts";

const config = loadConfig();
const db = createPool(config.databaseUrl);
await migrate(db);

const app = await buildServer({ db, config });

const shutdown = async () => {
  await app.close();
  await db.end();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

await app.listen({ host: config.host, port: config.port });
