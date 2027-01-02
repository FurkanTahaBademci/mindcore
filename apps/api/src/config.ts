export interface EmbeddingConfig {
  provider: "local" | "openai" | "none";
  model: string;
  baseUrl: string;
  apiKey?: string;
  dimensions?: number;
  /** Boşsa sağlayıcının varsayılanı kullanılır. */
  minSimilarity?: number;
  worker: boolean;
  cacheDir?: string;
}

export interface Config {
  host: string;
  port: number;
  logLevel: string;
  databaseUrl: string;
  defaultTokenBudget: number;
  embedding: EmbeddingConfig;
  /** Davet/sıfırlama bağlantılarının kökü (sondaki '/' olmadan). */
  publicUrl: string;
  /** mc_session çerezine Secure bayrağı eklenir (yalnızca yerel geliştirmede false). */
  sessionCookieSecure: boolean;
  /** Ters vekil (Caddy) arkasında X-Forwarded-For'a güvenilir; hız sınırı gerçek IP ile çalışır. */
  trustProxy: boolean;
  /**
   * Kayıt modu: "approval" (varsayılan) — herkes kayıt olabilir, yönetici onaylayınca giriş yapar;
   * "invite" — kayıt ucu kapalı, yalnızca davetle hesap açılır. Belirtilmezse "approval".
   */
  registrationMode?: RegistrationMode;
  /** Derlenmiş panelin klasörü; verilirse API paneli de sunar (yerel sunucu). Üretimde boş. */
  webDir?: string;
}

export type RegistrationMode = "approval" | "invite";

const DEFAULT_MODELS = {
  local: "Xenova/paraphrase-multilingual-MiniLM-L12-v2",
  openai: "text-embedding-3-small",
  none: "",
} as const;

const bool = (v: string | undefined, fallback: boolean) =>
  v === undefined || v === "" ? fallback : ["1", "true", "yes", "on"].includes(v.toLowerCase());

/** PUBLIC_URL'yi okur (CLI de kullanır). */
export const publicUrlFromEnv = (env = process.env) => (env.PUBLIC_URL || "http://localhost:5173").replace(/\/+$/, "");

/** REGISTRATION_MODE: approval (varsayılan) | invite. */
export function registrationModeFromEnv(env = process.env): RegistrationMode {
  const v = (env.REGISTRATION_MODE ?? "").trim().toLowerCase();
  if (v === "" || v === "approval") return "approval";
  if (v === "invite") return "invite";
  throw new Error(`REGISTRATION_MODE geçersiz: ${env.REGISTRATION_MODE} (approval | invite)`);
}

const num = (v: string | undefined) => (v === undefined || v === "" ? undefined : Number(v));

export function loadConfig(env = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL tanımlı değil (.env.example dosyasına bakın)");
  const provider = (env.EMBEDDING_PROVIDER ?? "local") as EmbeddingConfig["provider"];
  if (!["local", "openai", "none"].includes(provider)) {
    throw new Error(`EMBEDDING_PROVIDER geçersiz: ${provider} (local | openai | none)`);
  }
  return {
    host: env.HOST ?? "0.0.0.0",
    port: Number(env.PORT ?? 8787),
    logLevel: env.LOG_LEVEL ?? "info",
    databaseUrl,
    defaultTokenBudget: Number(env.DEFAULT_TOKEN_BUDGET ?? 2000),
    embedding: {
      provider,
      model: env.EMBEDDING_MODEL || DEFAULT_MODELS[provider],
      baseUrl: env.EMBEDDING_BASE_URL ?? "https://api.openai.com/v1",
      apiKey: env.EMBEDDING_API_KEY,
      dimensions: num(env.EMBEDDING_DIMENSIONS),
      minSimilarity: num(env.EMBEDDING_MIN_SIMILARITY),
      worker: env.EMBEDDING_WORKER !== "off",
      cacheDir: env.EMBEDDING_CACHE_DIR,
    },
    publicUrl: publicUrlFromEnv(env),
    sessionCookieSecure: bool(env.SESSION_COOKIE_SECURE, true),
    trustProxy: bool(env.TRUST_PROXY, false),
    registrationMode: registrationModeFromEnv(env),
    webDir: env.WEB_DIR || undefined,
  };
}
