import type { Embedder } from "@mindcore/core";
import type { Db } from "@mindcore/db";
import type { Config } from "./config.ts";

/** Modüllere enjekte edilen bağımlılıklar. Yeni altyapı servisleri (kuyruk, önbellek…) buraya eklenir. */
export interface Deps {
  db: Db;
  config: Config;
  /** null: anlamsal arama kapalı, yalnızca kelime araması. */
  embedder: Embedder | null;
  /** Yeni kayıt geldiğinde vektör işçisini uyandırır (yoksa no-op). */
  onMemoriesAdded?: () => void;
  /** Anlamsal arama başarısız olup kelime aramasına düşüldüğünde (loglama için). */
  onSearchDegraded?: (err: unknown) => void;
}
