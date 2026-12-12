import pg from "pg";

export type Db = pg.Pool;

export function createPool(connectionString = process.env.DATABASE_URL, max = Number(process.env.PG_POOL_MAX ?? 10)): Db {
  if (!connectionString) throw new Error("DATABASE_URL tanımlı değil");
  return new pg.Pool({ connectionString, max });
}
