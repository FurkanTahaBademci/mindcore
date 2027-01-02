/**
 * ~/.mindcore/credentials.json: sunucu adresi başına OAuth belirteçleri. Dosya 0600, klasör 0700
 * (Windows'ta mod yok sayılır; dosya kullanıcının profil klasöründe kalır). Yazma atomiktir
 * (geçici dosya + rename). Belirteçler hiçbir zaman ekrana basılmaz.
 */
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CliError } from "./errors.ts";

export const DEFAULT_URL = "https://mindcore.oynasakya.com";
/** `npm run local` ile açılan yerel sunucu (docs/LOCAL.md). */
export const LOCAL_URL = "http://localhost:8787";

export interface ServerCredentials {
  clientId: string;
  accessToken: string;
  refreshToken?: string;
  /** Erişim belirtecinin bitiş zamanı (ms, epoch). */
  expiresAt: number;
  scope?: string;
}

export interface CredentialsFile {
  version: 1;
  /** Son giriş yapılan ya da `mindcore use` ile seçilen sunucu; --url / MINDCORE_URL verilmezse bu kullanılır. */
  current?: string;
  servers: Record<string, ServerCredentials>;
}

export const emptyCredentials = (): CredentialsFile => ({ version: 1, servers: {} });

export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.MINDCORE_CONFIG_DIR || join(homedir(), ".mindcore");
}

export const credentialsPath = (dir = configDir()) => join(dir, "credentials.json");

/** "https://Host/mcp/" → "https://host". Yalnızca http(s) kabul edilir. */
export function normalizeUrl(raw: string): string {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new CliError(`Geçersiz sunucu adresi: ${raw}`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new CliError(`Sunucu adresi http(s) olmalı: ${raw}`);
  if (u.username || u.password) throw new CliError("Sunucu adresi kullanıcı bilgisi içeremez");
  let path = u.pathname.replace(/\/+$/, "");
  if (path.endsWith("/mcp")) path = path.slice(0, -4);
  return `${u.protocol}//${u.host}${path}`;
}

/** `mindcore use` hedefi: local | cloud | tam adres. */
export function serverAlias(target: string): string {
  if (target === "local") return LOCAL_URL;
  if (target === "cloud") return DEFAULT_URL;
  return normalizeUrl(target);
}

/** Öncelik: --url > MINDCORE_URL > seçili sunucu > varsayılan. */
export function resolveServerUrl(flag: string | undefined, env: NodeJS.ProcessEnv, file: CredentialsFile): string {
  return normalizeUrl(flag || env.MINDCORE_URL || file.current || DEFAULT_URL);
}

function isServerCredentials(v: unknown): v is ServerCredentials {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  return typeof o.clientId === "string" && typeof o.accessToken === "string" && typeof o.expiresAt === "number";
}

/** Dosya yoksa boş döner; bozuksa açıklayıcı hata (içerik basılmaz). */
export function readCredentials(path: string): CredentialsFile {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return emptyCredentials();
    throw err;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new CliError(`${path} okunamadı (geçersiz JSON). Dosyayı silip \`mindcore login\` çalıştırın.`);
  }
  const out = emptyCredentials();
  if (!parsed || typeof parsed !== "object") return out;
  const p = parsed as Record<string, unknown>;
  if (typeof p.current === "string") out.current = p.current;
  if (p.servers && typeof p.servers === "object") {
    for (const [url, creds] of Object.entries(p.servers as Record<string, unknown>)) {
      if (isServerCredentials(creds)) out.servers[url] = creds;
    }
  }
  return out;
}

/** Atomik yazar; dosya 0600, klasör 0700. Oturum da seçili sunucu da kalmadıysa dosyayı siler. */
export function writeCredentials(path: string, data: CredentialsFile): void {
  if (Object.keys(data.servers).length === 0 && (!data.current || data.current === DEFAULT_URL)) {
    rmSync(path, { force: true });
    return;
  }
  const dir = dirname(path);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    /* Windows: mod desteklenmez */
  }
  renameSync(tmp, path);
}

export function setServer(data: CredentialsFile, url: string, creds: ServerCredentials): CredentialsFile {
  return { ...data, current: url, servers: { ...data.servers, [url]: creds } };
}

export function removeServer(data: CredentialsFile, url: string): CredentialsFile {
  const servers = { ...data.servers };
  delete servers[url];
  const current = data.current === url ? Object.keys(servers)[0] : data.current;
  return current ? { version: 1, current, servers } : { version: 1, servers };
}

/** Belirteç bitmeden bu kadar önce yenilenir. */
export const REFRESH_SKEW_MS = 60_000;

export const needsRefresh = (c: ServerCredentials, now = Date.now()) => c.expiresAt - REFRESH_SKEW_MS <= now;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Basit dosya kilidi (O_EXCL). Yenileme belirteçleri dönüşümlü olduğundan iki süreç (ör. git kancası
 * ve elle çalıştırılan komut) aynı anda yenilerse sunucu ikinci kullanımı yeniden kullanım sayıp
 * bağlantıyı iptal eder; kilit bunu önler. 30 sn'den eski kilit sahipsiz sayılır.
 */
export async function withFileLock<T>(lockPath: string, fn: () => Promise<T>, timeoutMs = 20_000): Promise<T> {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  const start = Date.now();
  let fd: number | undefined;
  while (fd === undefined) {
    try {
      fd = openSync(lockPath, "wx", 0o600);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      try {
        if (Date.now() - statSync(lockPath).mtimeMs > 30_000) rmSync(lockPath, { force: true });
      } catch {
        /* bu arada silinmiş */
      }
      if (Date.now() - start > timeoutMs) throw new CliError(`Kilit alınamadı: ${lockPath}`);
      await sleep(100);
    }
  }
  try {
    return await fn();
  } finally {
    closeSync(fd);
    if (existsSync(lockPath)) rmSync(lockPath, { force: true });
  }
}
