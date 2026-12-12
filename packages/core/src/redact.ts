/**
 * Kaydedilmeden önce içerikteki bilinen gizli anahtar biçimlerini maskeler.
 * Bu bir güvenlik ağıdır, tam bir DLP çözümü değildir.
 */
const PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED:private-key]"],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g, "[REDACTED:api-key]"],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}\b/g, "[REDACTED:github-token]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED:aws-key]"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "[REDACTED:slack-token]"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, "[REDACTED:google-key]"],
  [/\bmc_[A-Za-z0-9]{32,}\b/g, "[REDACTED:mindcore-key]"],
  [
    /\b((?:password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*)(["']?)[^\s"']{6,}\2/gi,
    "$1[REDACTED]",
  ],
];

export function redactSecrets(text: string): { text: string; redactions: number } {
  let redactions = 0;
  let out = text;
  for (const [re, replacement] of PATTERNS) {
    out = out.replace(re, (...args) => {
      redactions++;
      // "$1" kullanan desen için grup değerini koru
      return replacement.replace("$1", String(args[1] ?? ""));
    });
  }
  return { text: out, redactions };
}
