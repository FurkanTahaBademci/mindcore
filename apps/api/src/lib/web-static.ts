/**
 * Derlenmiş web panelini (apps/web/dist) API ile aynı adresten sunar. Yerel sunucu kullanır
 * (docs/LOCAL.md); üretimde bu işi ters vekil (Caddy) yapar ve WEB_DIR boş bırakılır.
 *
 * Dosyalar açılışta belleğe alınır ve yalnızca birebir eşleşen yol sunulur; istekteki yol hiçbir
 * zaman dosya sistemine gitmez (../ ile klasör dışına çıkılamaz).
 */
import { readdirSync, readFileSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

/** Bu önekler API'ye aittir; bilinmeyenleri panele düşmez, JSON 404 alır. */
const API_PATH = /^\/(v1|mcp|oauth|health|\.well-known)(\/|$)/;

export type WebHandler = (req: FastifyRequest, reply: FastifyReply) => boolean;

/** İsteği panel karşıladıysa true döner. Bilinmeyen sayfa adresleri index.html'e düşer (SPA). */
export function createWebHandler(dir: string): WebHandler {
  const files = new Map<string, { body: Buffer; type: string }>();
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    files.set(`/${relative(dir, full).split(sep).join("/")}`, {
      body: readFileSync(full),
      type: TYPES[extname(entry.name).toLowerCase()] ?? "application/octet-stream",
    });
  }
  const index = files.get("/index.html");
  if (!index) throw new Error(`Web paneli bulunamadı: ${dir} (önce \`npm run web:build\`)`);

  return (req, reply) => {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    const path = req.url.split("?", 1)[0]!;
    if (API_PATH.test(path)) return false;
    const exact = files.get(path);
    if (!exact && !(req.headers.accept ?? "").includes("text/html")) return false;
    const file = exact ?? index;
    void reply
      .status(200)
      .header("content-type", file.type)
      // Derleme çıktısındaki /assets adları içerik özetlidir; diğerleri her açılışta yeniden sorulur.
      .header("cache-control", exact && path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache")
      .header("x-content-type-options", "nosniff")
      .header("x-frame-options", "DENY")
      .header("referrer-policy", "same-origin")
      .send(file.body);
    return true;
  };
}
