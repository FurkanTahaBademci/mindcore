import { createHash, randomBytes } from "node:crypto";

export const SESSION_COOKIE = "mc_session";
/** Kayan oturum ömrü. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** last_seen_at/expires_at her istekte değil, en fazla bu aralıkla yazılır. */
export const SESSION_TOUCH_MS = 5 * 60 * 1000;

/** Oturum, davet ve sıfırlama belirteçleri: 32 rastgele bayt; DB'de yalnızca SHA-256 özeti. */
export function generateToken(): { token: string; hash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, hash: hashToken(token) };
}

export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Cookie başlığını ayrıştırır (@fastify/cookie bağımlılığı olmadan). */
export function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0 || part.slice(0, i).trim() !== name) continue;
    const value = part.slice(i + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function sessionCookie(token: string, secure: boolean): string {
  return [
    `${SESSION_COOKIE}=${token}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/",
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

export function clearedSessionCookie(secure: boolean): string {
  return [`${SESSION_COOKIE}=`, "HttpOnly", "SameSite=Strict", "Path=/", "Max-Age=0", ...(secure ? ["Secure"] : [])].join("; ");
}
