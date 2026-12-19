import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** Erişim belirteci öneki: yalnızca /mcp'de geçerlidir. */
export const OAUTH_ACCESS_PREFIX = "mco_";
/** Yenileme belirteci öneki. */
export const OAUTH_REFRESH_PREFIX = "mcr_";
export const OAUTH_ACCESS_TTL_MS = 60 * 60 * 1000;
export const OAUTH_REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000;
export const OAUTH_CODE_TTL_MS = 60 * 1000;
export const OAUTH_REQUEST_TTL_MS = 10 * 60 * 1000;
/** Tek kapsam: MCP araçlarının tamamı. */
export const OAUTH_SCOPE = "mcp";

export const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");

export function generateSecret(prefix = ""): { token: string; hash: string } {
  const token = prefix + randomBytes(32).toString("base64url");
  return { token, hash: sha256Hex(token) };
}

export const generateClientId = () => "mcc_" + randomBytes(18).toString("base64url");

/** RFC 7636 S256: BASE64URL(SHA256(code_verifier)) === code_challenge. */
export function verifyPkce(verifier: string, challenge: string): boolean {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const computed = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

export const isValidCodeChallenge = (c: string) => /^[A-Za-z0-9\-_]{43,128}$/.test(c);

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);
/** Yönlendirme için asla kabul edilmeyen şemalar (özel şema serbest, bunlar hariç). */
const BLOCKED_SCHEMES = new Set([
  "javascript:", "data:", "vbscript:", "file:", "blob:", "about:", "filesystem:", "view-source:",
  "ws:", "wss:", "ftp:", "mailto:", "tel:", "sms:",
]);

const isLoopback = (u: URL) => u.protocol === "http:" && LOOPBACK_HOSTS.has(u.hostname);

/**
 * Kayıtta yönlendirme adresi denetimi: https, geri döngü http (127.0.0.1 / [::1] / localhost)
 * veya özel şema (cursor://, vscode://, claude://…). Parça (#) yasak. Hata varsa açıklamasını döndürür.
 */
export function redirectUriProblem(raw: string): string | null {
  if (raw.length > 2000) return "çok uzun";
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "geçerli bir mutlak URL değil";
  }
  if (u.hash || raw.includes("#")) return "parça (#) içeremez";
  if (u.username || u.password) return "kullanıcı bilgisi içeremez";
  if (u.protocol === "https:") return null;
  if (u.protocol === "http:") return isLoopback(u) ? null : "http yalnızca 127.0.0.1, [::1] veya localhost için kullanılabilir";
  if (BLOCKED_SCHEMES.has(u.protocol)) return `${u.protocol} şeması kullanılamaz`;
  if (!/^[a-z][a-z0-9+.-]*:$/.test(u.protocol)) return "geçersiz şema";
  return null;
}

/**
 * İstekteki redirect_uri'yi kayıtlı olanlarla eşler: birebir eşleşme; geri döngü http adreslerinde
 * port hariç (RFC 8252 §7.3 — yerel istemciler rastgele port açar).
 */
export function matchRedirectUri(requested: string, registered: readonly string[]): boolean {
  if (registered.includes(requested)) return true;
  let req: URL;
  try {
    req = new URL(requested);
  } catch {
    return false;
  }
  if (!isLoopback(req) || req.hash) return false;
  return registered.some((r) => {
    try {
      const reg = new URL(r);
      return (
        isLoopback(reg) &&
        reg.hostname === req.hostname &&
        reg.pathname === req.pathname &&
        reg.search === req.search
      );
    } catch {
      return false;
    }
  });
}

/** Yönlendirme adresine sorgu parametreleri ekler (mevcut sorguyu korur). */
export function withParams(uri: string, params: Record<string, string | null | undefined>): string {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) u.searchParams.set(k, v);
  return u.toString();
}

/** RFC 8707 `resource` karşılaştırması: şema/host büyük-küçük harf ve sondaki '/' farkı yok sayılır. */
export function normalizeResource(raw: string): string | null {
  try {
    const u = new URL(raw);
    if (u.hash) return null;
    return `${u.protocol}//${u.host}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return null;
  }
}
