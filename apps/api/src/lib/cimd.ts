import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import type { Readable } from "node:stream";
import { FailureLimiter } from "./rate-limit.ts";
import { redirectUriProblem } from "./oauth-tokens.ts";

/**
 * Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document; MCP 2025-11-25+).
 * `client_id` bir https URL'si olduğunda istemci üst verisi o adresten sunucu tarafında alınır.
 *
 * Güvenlik (SSRF): yalnızca https ve 443; DNS çözülür ve özel/geri döngü/bağlantı yerel/çoklu yayın/
 * ayrılmış adreslerin (IPv4 ve IPv6, IPv4-eşlemeli dahil) HERHANGİ biri dönerse reddedilir; bağlantı
 * çözülen adrese sabitlenir (yeniden çözümleme yok, TOCTOU yok); yönlendirme izlenmez; 5 sn zaman
 * aşımı, 5 KiB üst sınır, yalnızca application/json. Belgedeki client_id URL'yle birebir aynı olmalı.
 */

export const CIMD_MAX_BYTES = 5 * 1024;
export const CIMD_TIMEOUT_MS = 5_000;
export const CIMD_MIN_TTL_MS = 5 * 60 * 1000;
export const CIMD_MAX_TTL_MS = 24 * 60 * 60 * 1000;
export const CIMD_DEFAULT_TTL_MS = 60 * 60 * 1000;

export class CimdError extends Error {}

/** `client_id` bir üst veri belgesi adresi mi (DCR kimlikleri `mcc_` ile başlar). */
export const isCimdClientId = (clientId: string) => clientId.startsWith("https://");

/** Yalnızca küresel tek noktaya yayın (unicast) adreslere izin verilir. */
const blockedV4 = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], // "bu ağ"
  ["10.0.0.0", 8], // özel
  ["100.64.0.0", 10], // CGNAT
  ["127.0.0.0", 8], // geri döngü
  ["169.254.0.0", 16], // bağlantı yerel (bulut üst veri servisi 169.254.169.254 dahil)
  ["172.16.0.0", 12], // özel
  ["192.0.0.0", 24], // IETF protokol atamaları
  ["192.0.2.0", 24], // belgeleme
  ["192.88.99.0", 24], // 6to4 aktarımı
  ["192.168.0.0", 16], // özel
  ["198.18.0.0", 15], // kıyaslama
  ["198.51.100.0", 24], // belgeleme
  ["203.0.113.0", 24], // belgeleme
  ["224.0.0.0", 4], // çoklu yayın
  ["240.0.0.0", 4], // ayrılmış + yayın (255.255.255.255)
] as const) {
  blockedV4.addSubnet(net, prefix, "ipv4");
}

/** IPv6: yalnızca 2000::/3 (küresel unicast); içindeki özel amaçlı bloklar yine yasak. */
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new BlockList();
for (const [net, prefix] of [
  ["2001::", 23], // IETF protokol atamaları (Teredo 2001::/32 dahil)
  ["2001:db8::", 32], // belgeleme
  ["2002::", 16], // 6to4 (içinde IPv4 taşır)
  ["3fff::", 20], // belgeleme
] as const) {
  blockedV6.addSubnet(net, prefix, "ipv6");
}

/**
 * Adres dışarıdan erişilebilir küresel bir adres değilse true. ::1, fc00::/7, fe80::/10, ff00::/8,
 * IPv4-eşlemeli (::ffff:0:0/96) ve NAT64 (64:ff9b::/96) 2000::/3 dışında kaldığı için reddedilir.
 */
export function isForbiddenAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blockedV4.check(address, "ipv4");
  if (family === 6) {
    const a = address.split("%")[0]!; // bölge kimliği (fe80::1%eth0)
    return !globalV6.check(a, "ipv6") || blockedV6.check(a, "ipv6");
  }
  return true;
}

/** Belge adresi denetimi (DNS'ten önce). Sorun varsa açıklamasını döndürür. */
export function cimdUrlProblem(raw: string): string | null {
  if (raw.length > 2000) return "çok uzun";
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "geçerli bir URL değil";
  }
  if (u.protocol !== "https:") return "yalnızca https";
  if (u.port !== "" && u.port !== "443") return "yalnızca 443 numaralı port";
  if (u.username || u.password) return "kullanıcı bilgisi içeremez";
  if (u.hash || raw.includes("#")) return "parça (#) içeremez";
  if (u.pathname === "/" || u.pathname === "") return "yol bileşeni içermeli";
  // URL ayrıştırıcı nokta bölümlerini siler; ham metinde denetlenir.
  if (/\/\.\.?(\/|\?|$)/.test(raw.replace(/^https:\/\/[^/]*/i, ""))) return "nokta yol bölümleri içeremez";
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (isIP(host)) return "alan adı olmalı (IP adresi değil)";
  if (!host.includes(".")) return "tam nitelikli alan adı olmalı";
  return null;
}

export interface CimdFetchResult {
  status: number;
  headers: Record<string, string | undefined>;
  body: string;
}

/** Belgeyi alan işlev. Testlerde sahte olanı enjekte edilir. */
export type CimdFetcher = (url: URL) => Promise<CimdFetchResult>;

type LookupFn = (hostname: string) => Promise<{ address: string; family: number }[]>;

/** Akışı en fazla `max` bayt okur; aşarsa hata. */
export async function readLimited(stream: Readable, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > max) {
      stream.destroy();
      throw new CimdError(`belge ${max} bayttan büyük`);
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/**
 * Gerçek (ağ) belge alıcısı. `lookup` testlerde değiştirilebilir. Tüm çözülen adresler denetlenir;
 * bağlantı ilk adrese sabitlenir (https.request `lookup` seçeneği yalnızca o adresi döndürür), TLS SNI
 * ve sertifika doğrulaması yine alan adıyla yapılır. Yönlendirmeler izlenmez (3xx olduğu gibi döner).
 */
export function createSafeFetcher(opts: { lookup?: LookupFn; timeoutMs?: number; maxBytes?: number } = {}): CimdFetcher {
  const lookup: LookupFn = opts.lookup ?? ((h) => dnsLookup(h, { all: true, verbatim: true }));
  const timeoutMs = opts.timeoutMs ?? CIMD_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? CIMD_MAX_BYTES;

  return async (url) => {
    const problem = cimdUrlProblem(url.toString());
    if (problem) throw new CimdError(`client_id adresi kabul edilmedi: ${problem}`);
    const hostname = url.hostname;
    const deadline = Date.now() + timeoutMs;

    let timer: NodeJS.Timeout | undefined;
    const addresses = await Promise.race([
      lookup(hostname),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new CimdError("DNS zaman aşımı")), timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
    if (addresses.length === 0) throw new CimdError("alan adı çözülemedi");
    for (const a of addresses) {
      if (isForbiddenAddress(a.address)) throw new CimdError("alan adı izin verilmeyen bir adrese çözülüyor");
    }
    const pinned = addresses[0]!;

    return new Promise<CimdFetchResult>((resolve, reject) => {
      const req = httpsRequest(
        {
          protocol: "https:",
          hostname,
          port: 443,
          path: url.pathname + url.search,
          method: "GET",
          agent: false,
          headers: { accept: "application/json", "user-agent": "MINDCORE-OAuth/1 (+client-id-metadata-document)" },
          // Sabitleme: Node bu alan adını yeniden çözmez, yalnızca denetlenen adrese bağlanır.
          lookup: ((_h: string, o: { all?: boolean }, cb: (...args: unknown[]) => void) => {
            if (o?.all) cb(null, [{ address: pinned.address, family: pinned.family }]);
            else cb(null, pinned.address, pinned.family);
          }) as never,
          timeout: Math.max(1, deadline - Date.now()),
        },
        (res) => {
          const headers: Record<string, string | undefined> = {};
          for (const [k, v] of Object.entries(res.headers)) headers[k] = Array.isArray(v) ? v.join(", ") : v;
          const status = res.statusCode ?? 0;
          const declared = Number(headers["content-length"]);
          if (status !== 200 || (Number.isFinite(declared) && declared > maxBytes)) {
            res.destroy();
            resolve({ status, headers, body: "" });
            return;
          }
          readLimited(res, maxBytes)
            .then((buf) => resolve({ status, headers, body: buf.toString("utf8") }))
            .catch(reject);
        },
      );
      const overall = setTimeout(() => req.destroy(new CimdError("zaman aşımı")), Math.max(1, deadline - Date.now()));
      req.on("timeout", () => req.destroy(new CimdError("zaman aşımı")));
      req.on("error", (err) => reject(err instanceof CimdError ? err : new CimdError(`belge alınamadı: ${err.message}`)));
      req.on("close", () => clearTimeout(overall));
      req.end();
    });
  };
}

export interface CimdClient {
  clientId: string;
  name: string;
  uri: string | null;
  redirectUris: string[];
  /** client_id adresinin alan adı (onay ekranında "doğrulanmış alan adı"). */
  host: string;
}

/** Cache-Control max-age → [5 dk, 24 sa] aralığına sıkıştırılmış ömür. */
export function cacheTtlMs(cacheControl: string | undefined): number {
  if (!cacheControl) return CIMD_DEFAULT_TTL_MS;
  const cc = cacheControl.toLowerCase();
  if (/(^|,)\s*(no-store|no-cache)\s*(,|$)/.test(cc)) return CIMD_MIN_TTL_MS;
  const m = /(?:^|,)\s*max-age\s*=\s*"?(\d+)"?/.exec(cc);
  if (!m) return CIMD_DEFAULT_TTL_MS;
  const ms = Number(m[1]) * 1000;
  return Math.min(CIMD_MAX_TTL_MS, Math.max(CIMD_MIN_TTL_MS, ms));
}

const asStringArray = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null);

/** Alınan yanıtı doğrular ve istemciye çevirir. */
export function parseCimdResponse(clientId: string, res: CimdFetchResult, maxBytes = CIMD_MAX_BYTES): CimdClient {
  if (res.status >= 300 && res.status < 400) throw new CimdError("yönlendirme izlenmez");
  if (res.status !== 200) throw new CimdError(`belge alınamadı (HTTP ${res.status})`);
  const ct = (res.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (ct !== "application/json") throw new CimdError("belge application/json değil");
  if (Buffer.byteLength(res.body, "utf8") > maxBytes) throw new CimdError(`belge ${maxBytes} bayttan büyük`);
  let doc: unknown;
  try {
    doc = JSON.parse(res.body);
  } catch {
    throw new CimdError("belge geçerli JSON değil");
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) throw new CimdError("belge bir JSON nesnesi değil");
  const d = doc as Record<string, unknown>;
  if (d.client_id !== clientId) throw new CimdError("belgedeki client_id adresle aynı değil");
  if ("client_secret" in d || "client_secret_expires_at" in d) throw new CimdError("belge client_secret içeremez");
  const method = d.token_endpoint_auth_method ?? "none";
  if (method !== "none") throw new CimdError("yalnızca token_endpoint_auth_method=none desteklenir");
  const redirectUris = asStringArray(d.redirect_uris);
  if (!redirectUris || redirectUris.length === 0 || redirectUris.length > 10) {
    throw new CimdError("redirect_uris 1-10 adresten oluşmalı");
  }
  for (const uri of redirectUris) {
    const problem = redirectUriProblem(uri);
    if (problem) throw new CimdError(`redirect_uri geçersiz (${uri}): ${problem}`);
  }
  const grantTypes = d.grant_types === undefined ? ["authorization_code"] : asStringArray(d.grant_types);
  // Belge istemcinin TÜM yeteneklerini anlatır (VS Code device_code da yazar), yalnızca bizimle kullanacaklarını
  // değil: fazlası yok sayılır. Yeni yetki doğmaz, /oauth/token yalnızca kod ve yenileme akışını kabul eder.
  if (!grantTypes?.includes("authorization_code")) throw new CimdError("grant_types authorization_code içermeli");
  const responseTypes = d.response_types === undefined ? ["code"] : asStringArray(d.response_types);
  if (!responseTypes?.includes("code")) throw new CimdError("response_types code içermeli");

  const host = new URL(clientId).hostname;
  const rawName = typeof d.client_name === "string" ? d.client_name.replace(/[\u0000-\u001f\u007f]/g, "").trim() : "";
  let uri: string | null = null;
  if (typeof d.client_uri === "string") {
    try {
      const u = new URL(d.client_uri);
      if (u.protocol === "https:") uri = u.toString();
    } catch {
      // yalnızca gösterim amaçlı; geçersizse yok sayılır
    }
  }
  return { clientId, name: rawName.slice(0, 200) || host, uri, redirectUris, host };
}

/** Bellek içi, boyutu sınırlı (LRU) önbellek + alan adı başına hız sınırı + eşzamanlı isteği birleştirme. */
export class CimdResolver {
  private readonly cache = new Map<string, { client: CimdClient; expiresAt: number }>();
  private readonly inflight = new Map<string, Promise<CimdClient>>();
  private readonly hostLimiter: FailureLimiter;
  private readonly globalLimiter: FailureLimiter;

  constructor(
    private readonly fetcher: CimdFetcher,
    private readonly opts: {
      maxEntries?: number;
      perHostMax?: number;
      globalMax?: number;
      windowMs?: number;
      now?: () => number;
    } = {},
  ) {
    const windowMs = opts.windowMs ?? 10 * 60 * 1000;
    this.hostLimiter = new FailureLimiter(opts.perHostMax ?? 20, windowMs, 10_000);
    this.globalLimiter = new FailureLimiter(opts.globalMax ?? 300, windowMs, 1);
  }

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  /** Test ve izleme için. */
  get cacheSize() {
    return this.cache.size;
  }

  async resolve(clientId: string): Promise<CimdClient> {
    const problem = cimdUrlProblem(clientId);
    if (problem) throw new CimdError(`client_id adresi kabul edilmedi: ${problem}`);
    // Normalleştirilmiş biçim birebir aynı olmalı (belgedeki client_id ile karşılaştırma tek anlamlı olsun).
    if (new URL(clientId).toString() !== clientId) throw new CimdError("client_id adresi normal biçimde değil");

    const hit = this.cache.get(clientId);
    if (hit && hit.expiresAt > this.now()) {
      this.cache.delete(clientId); // LRU: sona taşı
      this.cache.set(clientId, hit);
      return hit.client;
    }
    if (hit) this.cache.delete(clientId);

    const pending = this.inflight.get(clientId);
    if (pending) return pending;

    const host = new URL(clientId).hostname;
    if (this.hostLimiter.hit(host, this.now()) || this.globalLimiter.hit("*", this.now())) {
      throw new CimdError("bu alan adından çok fazla istemci belgesi istendi; daha sonra deneyin");
    }

    const p = (async () => {
      const res = await this.fetcher(new URL(clientId));
      const client = parseCimdResponse(clientId, res);
      const max = this.opts.maxEntries ?? 500;
      while (this.cache.size >= max) {
        const oldest = this.cache.keys().next().value;
        if (oldest === undefined) break;
        this.cache.delete(oldest);
      }
      this.cache.set(clientId, { client, expiresAt: this.now() + cacheTtlMs(res.headers["cache-control"]) });
      return client;
    })().finally(() => this.inflight.delete(clientId));
    this.inflight.set(clientId, p);
    return p;
  }
}
