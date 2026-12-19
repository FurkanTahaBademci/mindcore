/**
 * Kaydedilmeden önce içerikteki bilinen gizli anahtar biçimlerini maskeler.
 * Bu bir güvenlik ağıdır, tam bir DLP çözümü değildir: bilinen önekli anahtarlar,
 * "anahtar = değer" atamaları ve URL içindeki parolalar yakalanır; serbest metindeki
 * önceden bilinmeyen biçimler yakalanmaz. Ölçüm: packages/core/src/redact.test.ts.
 */
type Replacer = string | ((...groups: string[]) => string);

/** Değer zaten maskelenmişse veya kod içinde bir başvuruysa (process.env.X, ${X}) dokunma. */
const NOT_A_VALUE = String.raw`(?!\[REDACTED|process\.env|os\.environ|\$\{|\$[A-Z_])`;

/** Değeri gizli olan anahtar adları; adın sonu eşleşir (DB_PASSWORD, GITHUB_TOKEN, client_secret…). */
const SECRET_KEY_NAMES = [
  "password",
  "passwd",
  "pwd",
  "secret",
  "secret[_-]?key",
  "token",
  "api[_-]?key",
  "apikey",
  "access[_-]?key",
  "private[_-]?key",
  "accountkey",
  "sharedaccesskey",
].join("|");

const PATTERNS: Array<[RegExp, Replacer]> = [
  // PEM özel anahtar; END satırı yoksa (kesilmiş içerik) base64 bloğunun sonuna kadar.
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[A-Za-z0-9+/=\s]*)/g,
    "[REDACTED:private-key]",
  ],
  // OpenAI / Anthropic: en az 32 karakter ve bir rakam ("sk-learn-..." gibi paket adları eşleşmesin).
  [/\bsk-(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{32,}/g, "[REDACTED:api-key]"],
  [/\b[rs]k_(?:live|test)_[A-Za-z0-9]{16,}/g, "[REDACTED:stripe-key]"],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}/g, "[REDACTED:github-token]"],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, "[REDACTED:github-token]"],
  [/\bglpat-[A-Za-z0-9_-]{20,}/g, "[REDACTED:gitlab-token]"],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[REDACTED:aws-key]"],
  [/\bxox[abeprs]-[A-Za-z0-9-]{10,}/g, "[REDACTED:slack-token]"],
  [/https:\/\/hooks\.slack\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/_-]+/g, "[REDACTED:slack-webhook]"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, "[REDACTED:google-key]"],
  [/\bmc[oru]_[A-Za-z0-9_-]{32,}/g, "[REDACTED:mindcore-token]"],
  [/\bmc_[A-Za-z0-9]{32,}\b/g, "[REDACTED:mindcore-key]"],
  [/\bnpm_[A-Za-z0-9]{36}\b/g, "[REDACTED:npm-token]"],
  [/\bhf_[A-Za-z0-9]{30,}\b/g, "[REDACTED:hf-token]"],
  [/\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, "[REDACTED:sendgrid-key]"],
  [/\bSK[0-9a-fA-F]{32}\b/g, "[REDACTED:twilio-key]"],
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{10,}/g, "[REDACTED:jwt]"],
  // Authorization başlıkları
  [/\b((?:Bearer|Basic)\s+)[A-Za-z0-9._~+/-]{16,}=*/gi, (_m, pre) => `${pre}[REDACTED]`],
  // scheme://kullanıcı:parola@sunucu
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:)[^\s@/]{3,}@/gi, (_m, pre) => `${pre}[REDACTED]@`],
  // anahtar = değer / "anahtar": "değer" / anahtar: değer (env, JSON, YAML, bağlantı dizgeleri)
  [
    new RegExp(
      String.raw`\b([\w.-]*?(?:${SECRET_KEY_NAMES})["']?\s*[:=]\s*)` +
        String.raw`(?:(["'])${NOT_A_VALUE}([^"'\n]{4,})\2|${NOT_A_VALUE}([^\s"',;]{6,}))`,
      "gi",
    ),
    (_m, pre, quote) => (quote ? `${pre}${quote}[REDACTED]${quote}` : `${pre}[REDACTED]`),
  ],
  // Türkçe: "şifre: X", "parolası X" — değer en az 6 karakter ve rakam/simge içermeli (düzyazı eşleşmesin).
  [
    /(?<![\p{L}\p{N}_])((?:şifre|parola)(?:si|sı|m|miz|niz|nız)?[ \t]*[:=]?[ \t]+|(?:şifre|parola)(?:si|sı|m|miz|niz|nız)?[ \t]*[:=][ \t]*)(?=[^\s"']*[\d!@#$%^&*])[^\s"']{6,}/giu,
    (_m, pre) => `${pre}[REDACTED]`,
  ],
];

export function redactSecrets(text: string): { text: string; redactions: number } {
  let redactions = 0;
  let out = text;
  for (const [re, replacement] of PATTERNS) {
    out = out.replace(re, (...args: unknown[]) => {
      redactions++;
      if (typeof replacement === "string") return replacement;
      const groups = args.slice(0, -2).map((g) => (g === undefined ? "" : String(g)));
      return replacement(...groups);
    });
  }
  return { text: out, redactions };
}

/**
 * Nesne/dizi içindeki tüm metin değerlerini (anahtarlara dokunmadan) maskeler.
 * Hafıza kaydının metadata, tags gibi alanları için.
 */
export function redactDeep<T>(value: T): { value: T; redactions: number } {
  let redactions = 0;
  const walk = (v: unknown, depth: number): unknown => {
    if (typeof v === "string") {
      const r = redactSecrets(v);
      redactions += r.redactions;
      return r.text;
    }
    if (depth > 20 || v === null || typeof v !== "object") return v;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x, depth + 1)]));
  };
  return { value: walk(value, 0) as T, redactions };
}
