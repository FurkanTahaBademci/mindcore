/**
 * OAuth 2.1 istemcisi (docs/MCP-OAUTH.md): keşif (RFC 8414), dinamik kayıt (RFC 7591),
 * PKCE S256 (RFC 7636), geri döngü yönlendirmesi (RFC 8252), belirteç yenileme ve iptal (RFC 7009).
 */
import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { CliError } from "./errors.ts";
import type { ServerCredentials } from "./credentials.ts";

export const CLIENT_NAME = "MINDCORE CLI";
export const SCOPE = "mcp";
export const CALLBACK_PATH = "/callback";

export interface AuthServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  revocation_endpoint?: string;
  code_challenge_methods_supported?: string[];
}

const b64url = (buf: Buffer) => buf.toString("base64url");

/** 43 karakterlik rastgele code_verifier (32 bayt). */
export const createVerifier = () => b64url(randomBytes(32));
export const challengeFor = (verifier: string) => b64url(createHash("sha256").update(verifier, "ascii").digest());
export const randomState = () => b64url(randomBytes(16));

/** Erişim belirtecinin bağlandığı kaynak. */
export const resourceFor = (baseUrl: string) => `${baseUrl}/mcp`;

export function buildAuthorizeUrl(
  meta: AuthServerMetadata,
  p: { clientId: string; redirectUri: string; challenge: string; state: string; resource: string },
): string {
  const u = new URL(meta.authorization_endpoint);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", p.clientId);
  u.searchParams.set("redirect_uri", p.redirectUri);
  u.searchParams.set("code_challenge", p.challenge);
  u.searchParams.set("code_challenge_method", "S256");
  u.searchParams.set("state", p.state);
  u.searchParams.set("scope", SCOPE);
  u.searchParams.set("resource", p.resource);
  return u.toString();
}

/**
 * Geri dönüş adresini doğrular ve `code`'u döndürür. state uyuşmazlığı, hata yanıtı ve
 * (RFC 9207) yanlış `iss` reddedilir.
 */
export function parseCallback(url: URL, expectedState: string, issuer: string): string {
  const q = url.searchParams;
  if (q.get("state") !== expectedState) throw new CliError("Yetkilendirme yanıtı doğrulanamadı (state uyuşmuyor).");
  const iss = q.get("iss");
  if (iss !== null && iss.replace(/\/+$/, "") !== issuer.replace(/\/+$/, "")) {
    throw new CliError("Yetkilendirme yanıtı beklenmeyen bir sunucudan geldi (iss uyuşmuyor).");
  }
  const error = q.get("error");
  if (error) {
    if (error === "access_denied") throw new CliError("Bağlantı panelde reddedildi.");
    throw new CliError(`Yetkilendirme hatası: ${error}${q.get("error_description") ? ` — ${q.get("error_description")}` : ""}`);
  }
  const code = q.get("code");
  if (!code) throw new CliError("Yetkilendirme yanıtında code yok.");
  return code;
}

interface TokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  scope?: unknown;
  error?: unknown;
  error_description?: unknown;
}

export function tokenResponseToCredentials(body: TokenResponse, clientId: string, now = Date.now()): ServerCredentials {
  if (typeof body.access_token !== "string" || !body.access_token) throw new CliError("Belirteç yanıtı geçersiz.");
  const expiresIn = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600;
  const creds: ServerCredentials = { clientId, accessToken: body.access_token, expiresAt: now + expiresIn * 1000 };
  if (typeof body.refresh_token === "string" && body.refresh_token) creds.refreshToken = body.refresh_token;
  if (typeof body.scope === "string") creds.scope = body.scope;
  return creds;
}

async function readJson(res: Response): Promise<Record<string, unknown>> {
  const text = await res.text();
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function discover(baseUrl: string): Promise<AuthServerMetadata> {
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/.well-known/oauth-authorization-server`, { headers: { accept: "application/json" } });
  } catch (err) {
    throw new CliError(`${baseUrl} adresine ulaşılamadı: ${(err as Error).message}`);
  }
  if (!res.ok) throw new CliError(`OAuth keşfi başarısız (${res.status}). Sunucu adresi doğru mu? ${baseUrl}`);
  const meta = (await readJson(res)) as unknown as AuthServerMetadata;
  if (!meta.authorization_endpoint || !meta.token_endpoint) throw new CliError("OAuth keşif yanıtı eksik.");
  if (meta.code_challenge_methods_supported && !meta.code_challenge_methods_supported.includes("S256")) {
    throw new CliError("Sunucu PKCE S256 desteklemiyor.");
  }
  return meta;
}

export async function registerClient(meta: AuthServerMetadata, redirectUri: string): Promise<string> {
  if (!meta.registration_endpoint) throw new CliError("Sunucu dinamik istemci kaydını desteklemiyor.");
  const res = await fetch(meta.registration_endpoint, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      client_name: CLIENT_NAME,
      redirect_uris: [redirectUri],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
      scope: SCOPE,
    }),
  });
  const body = await readJson(res);
  if (!res.ok || typeof body.client_id !== "string") {
    throw new CliError(`İstemci kaydı başarısız (${res.status})${body.error_description ? `: ${body.error_description}` : ""}`);
  }
  return body.client_id;
}

async function tokenRequest(meta: AuthServerMetadata, params: Record<string, string>): Promise<{ status: number; body: TokenResponse }> {
  const res = await fetch(meta.token_endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(params).toString(),
  });
  return { status: res.status, body: (await readJson(res)) as TokenResponse };
}

export async function exchangeCode(
  meta: AuthServerMetadata,
  p: { clientId: string; code: string; verifier: string; redirectUri: string; resource: string },
): Promise<ServerCredentials> {
  const { status, body } = await tokenRequest(meta, {
    grant_type: "authorization_code",
    code: p.code,
    client_id: p.clientId,
    code_verifier: p.verifier,
    redirect_uri: p.redirectUri,
    resource: p.resource,
  });
  if (status !== 200) {
    throw new CliError(`Belirteç alınamadı (${status})${body.error_description ? `: ${String(body.error_description)}` : ""}`);
  }
  return tokenResponseToCredentials(body, p.clientId);
}

/** Yenileme: `invalid_grant` → null (yeniden giriş gerekir). */
export async function refreshTokens(
  meta: AuthServerMetadata,
  creds: ServerCredentials,
  resource: string,
): Promise<ServerCredentials | null> {
  if (!creds.refreshToken) return null;
  const { status, body } = await tokenRequest(meta, {
    grant_type: "refresh_token",
    refresh_token: creds.refreshToken,
    client_id: creds.clientId,
    resource,
  });
  if (status === 400 || status === 401) return null;
  if (status !== 200) throw new CliError(`Belirteç yenilenemedi (${status}).`);
  const next = tokenResponseToCredentials(body, creds.clientId);
  // Sunucu yeni yenileme belirteci vermediyse eskisi geçerli kalır.
  if (!next.refreshToken) next.refreshToken = creds.refreshToken;
  return next;
}

/** RFC 7009; hata yutulur (iptal en iyi çabadır). */
export async function revokeToken(meta: AuthServerMetadata, clientId: string, token: string, hint: string): Promise<void> {
  if (!meta.revocation_endpoint) return;
  try {
    await fetch(meta.revocation_endpoint, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token, token_type_hint: hint, client_id: clientId }).toString(),
    });
  } catch {
    /* çevrimdışı: yerel kimlik yine silinir */
  }
}

const PAGE = (title: string, text: string) =>
  `<!doctype html><html lang="tr"><head><meta charset="utf-8"><title>MINDCORE CLI</title>` +
  `<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;line-height:1.5}</style>` +
  `</head><body><h1>${title}</h1><p>${text}</p></body></html>`;

export interface LoopbackListener {
  redirectUri: string;
  /** Geri dönüşü bekler; doğrulanmış `code` döner. */
  waitForCode(state: string, issuer: string, timeoutMs: number): Promise<string>;
  close(): void;
}

/** 127.0.0.1 üzerinde rastgele portta tek kullanımlık geri dönüş sunucusu. */
export async function startLoopback(): Promise<LoopbackListener> {
  let onRequest: ((url: URL) => { ok: boolean; message: string }) | null = null;
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== CALLBACK_PATH || !onRequest) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Bulunamadı");
      return;
    }
    const r = onRequest(url);
    res
      .writeHead(r.ok ? 200 : 400, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" })
      .end(r.ok ? PAGE("Giriş tamamlandı", "Bu sekmeyi kapatıp terminale dönebilirsiniz.") : PAGE("Giriş başarısız", r.message));
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new CliError("Yerel geri dönüş sunucusu açılamadı.");
  const redirectUri = `http://127.0.0.1:${addr.port}${CALLBACK_PATH}`;

  return {
    redirectUri,
    waitForCode(state, issuer, timeoutMs) {
      return new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => {
          onRequest = null;
          reject(new CliError("Giriş zaman aşımına uğradı (tarayıcıda onay verilmedi)."));
        }, timeoutMs);
        onRequest = (url) => {
          try {
            const code = parseCallback(url, state, issuer);
            clearTimeout(timer);
            onRequest = null;
            resolve(code);
            return { ok: true, message: "" };
          } catch (err) {
            const message = (err as Error).message;
            // Yanlış state'li bir istek (başka bir sekme) akışı bozmasın; diğer hatalar akışı bitirir.
            if (!/state/.test(message)) {
              clearTimeout(timer);
              onRequest = null;
              reject(err);
            }
            return { ok: false, message };
          }
        };
      });
    },
    close() {
      server.close();
      server.closeAllConnections?.();
    },
  };
}
