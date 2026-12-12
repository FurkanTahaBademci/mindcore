import type { Db } from "@mindcore/db";
import type { Config } from "./config.ts";

/** Modüllere enjekte edilen bağımlılıklar. Yeni altyapı servisleri (embedder, kuyruk…) buraya eklenir. */
export interface Deps {
  db: Db;
  config: Config;
}
