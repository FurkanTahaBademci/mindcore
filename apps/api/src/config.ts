export interface Config {
  host: string;
  port: number;
  logLevel: string;
  databaseUrl: string;
  defaultTokenBudget: number;
}

export function loadConfig(env = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error("DATABASE_URL tanımlı değil (.env.example dosyasına bakın)");
  return {
    host: env.HOST ?? "0.0.0.0",
    port: Number(env.PORT ?? 8787),
    logLevel: env.LOG_LEVEL ?? "info",
    databaseUrl,
    defaultTokenBudget: Number(env.DEFAULT_TOKEN_BUDGET ?? 2000),
  };
}
