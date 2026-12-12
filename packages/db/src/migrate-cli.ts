import { createPool } from "./pool.ts";
import { migrate } from "./migrate.ts";

const db = createPool();
try {
  await migrate(db);
  console.log("şema güncel");
} finally {
  await db.end();
}
