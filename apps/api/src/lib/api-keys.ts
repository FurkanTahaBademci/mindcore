import { createHash, randomBytes } from "node:crypto";

const PREFIX = "mc_";

/** Yeni anahtar üretir. Düz metin yalnızca bir kez kullanıcıya gösterilir; DB'de özeti tutulur. */
export function generateApiKey(): { plaintext: string; prefix: string; hash: string } {
  const plaintext = PREFIX + randomBytes(24).toString("base64url").replace(/[-_]/g, "x");
  return { plaintext, prefix: plaintext.slice(0, 10), hash: hashApiKey(plaintext) };
}

export function hashApiKey(plaintext: string): string {
  return createHash("sha256").update(plaintext).digest("hex");
}
