import type { FastifyRequest } from "fastify";

const REDACTED = "[gizli]";

/** Yolunda gizli belirteç taşıyan uçlar: belirteç parçası maskelenir. */
const SECRET_PATH_SEGMENTS: RegExp[] = [
  /^(\/v1\/auth\/invitations\/)[^/?#]+/,
  /^(\/invite\/)[^/?#]+/,
  // Kod grafiği tek kullanımlık yükleme adresi (docs/CODE-GRAPH.md)
  /^(\/v1\/graph-uploads\/)[^/?#]+/,
];

/** Sorgu dizgisinde hiçbir zaman loglanmaması gereken parametreler (her yolda). */
const SECRET_QUERY_KEYS = new Set([
  "code",
  "code_verifier",
  "refresh_token",
  "access_token",
  "id_token",
  "token",
  "client_secret",
  "password",
  "state",
]);

/**
 * Log satırına yazılacak URL'den gizli bilgileri çıkarır:
 *  - davet/sıfırlama belirteci yol parçası → [gizli]
 *  - /oauth/* yollarında sorgu dizgisinin tamamı → ?[gizli]
 *  - diğer yollarda code, refresh_token vb. sorgu parametrelerinin değeri → [gizli]
 */
export function redactUrl(url: string | undefined): string | undefined {
  if (!url) return url;
  const q = url.indexOf("?");
  let path = q < 0 ? url : url.slice(0, q);
  const query = q < 0 ? "" : url.slice(q + 1);
  for (const re of SECRET_PATH_SEGMENTS) path = path.replace(re, `$1${REDACTED}`);
  if (!query) return path;
  if (/^\/oauth(\/|$)/.test(path)) return `${path}?${REDACTED}`;
  const parts = query.split("&").map((pair) => {
    const eq = pair.indexOf("=");
    const rawKey = eq < 0 ? pair : pair.slice(0, eq);
    let key = rawKey;
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, " "));
    } catch {
      /* bozuk kodlama: ham anahtar kullanılır */
    }
    return eq >= 0 && SECRET_QUERY_KEYS.has(key.toLowerCase()) ? `${rawKey}=${REDACTED}` : pair;
  });
  return `${path}?${parts.join("&")}`;
}

/** Fastify'ın varsayılan istek serileştiricisinin URL'yi maskeleyen hali. */
export function requestSerializer(req: FastifyRequest) {
  return {
    method: req.method,
    url: redactUrl(req.url),
    host: req.host,
    remoteAddress: req.ip,
    remotePort: req.socket ? req.socket.remotePort : undefined,
  };
}

/** Sunucunun logger ayarları (server.ts ve testler ortak kullanır). */
export function loggerOptions(level: string) {
  return {
    level,
    redact: ["req.headers.authorization", "req.headers.cookie"],
    serializers: { req: requestSerializer },
  };
}
