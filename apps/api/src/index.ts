import { createPool } from "@mindcore/db";
import { loadConfig } from "./config.ts";
import { runServer } from "./run.ts";

const config = loadConfig();
const server = await runServer(config, createPool(config.databaseUrl));

const shutdown = async () => {
  await server.stop();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
