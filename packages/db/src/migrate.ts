import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Db } from "./pool.ts";

const DIR = fileURLToPath(new URL("./migrations/", import.meta.url));

/** migrations/ altındaki .sql dosyalarını sırayla ve her biri tek transaction'da uygular. */
export async function migrate(db: Db, log: (msg: string) => void = console.log): Promise<void> {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const { rows } = await db.query<{ name: string }>("SELECT name FROM schema_migrations");
  const applied = new Set(rows.map((r) => r.name));
  const files = (await readdir(DIR)).filter((f) => f.endsWith(".sql")).sort();

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(DIR + file, "utf8");
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations(name) VALUES ($1)", [file]);
      await client.query("COMMIT");
      log(`migration uygulandı: ${file}`);
    } catch (err) {
      await client.query("ROLLBACK");
      throw new Error(`migration başarısız: ${file}: ${(err as Error).message}`);
    } finally {
      client.release();
    }
  }
}
