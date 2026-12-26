import { z } from "zod";
import { AppError, NotFound } from "@mindcore/core";
import * as repo from "@mindcore/db";
import type { Deps } from "../../deps.ts";
import {
  generateClientId,
  generateSecret,
  isValidCodeChallenge,
  matchRedirectUri,
  normalizeResource,
  OAUTH_ACCESS_PREFIX,
  OAUTH_ACCESS_TTL_MS,
  OAUTH_CODE_TTL_MS,
  OAUTH_REFRESH_PREFIX,
  OAUTH_REFRESH_TTL_MS,
  OAUTH_REQUEST_TTL_MS,
  OAUTH_SCOPE,
  redirectUriProblem,
  sha256Hex,
  verifyPkce,
  withParams,
} from "../../lib/oauth-tokens.ts";
import { CimdError, CimdResolver, createSafeFetcher, isCimdClientId } from "../../lib/cimd.ts";

/** RFC 6749 §5.2 / RFC 7591 §3.2.2 biçiminde hata: `{ error, error_description }`. */
export class OAuthError extends Error {
  constructor(
    readonly error: string,
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
  }
}

/** /oauth/authorize'da yönlendirme yapılamayacak hata (geçersiz client_id/redirect_uri): HTML sayfa. */
export class AuthorizePageError extends Error {}

const RegisterInput = z.object({
  redirect_uris: z.array(z.string()).min(1).max(10),
  client_name: z.string().max(200).optional(),
  client_uri: z.string().max(500).optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  token_endpoint_auth_method: z.string().optional(),
  scope: z.string().max(500).optional(),
});

const str = (v: unknown) => (typeof v === "string" && v !== "" ? v : undefined);

export function oauthUrls(publicUrl: string) {
  return {
    issuer: publicUrl,
    resource: `${publicUrl}/mcp`,
    resourceMetadata: `${publicUrl}/.well-known/oauth-protected-resource`,
  };
}

export function oauthService(deps: Deps) {
  const { db, config } = deps;
  const urls = oauthUrls(config.publicUrl);
  const acceptedResources = new Set([normalizeResource(urls.resource), normalizeResource(config.publicUrl)]);

  const cimd = new CimdResolver(deps.cimdFetcher ?? createSafeFetcher());

  /**
   * client_id'ye göre istemciyi bulur. https adresi ise Client ID Metadata Document'tır: belge
   * (önbellekten ya da SSRF korumalı alımla) doğrulanır ve istemci kaydı belgeden güncellenir.
   */
  async function loadClient(clientId: string) {
    if (!isCimdClientId(clientId)) return repo.findOAuthClient(db, clientId);
    let doc;
    try {
      doc = await cimd.resolve(clientId);
    } catch (err) {
      const reason = err instanceof CimdError ? err.message : "belge alınamadı";
      throw new AuthorizePageError(`İstemci üst veri belgesi kabul edilmedi: ${reason}`);
    }
    const client = await repo.upsertCimdOAuthClient(db, doc);
    if (!client) throw new AuthorizePageError("Bilinmeyen istemci (client_id).");
    return client;
  }

  const resourceOk = (raw: string | undefined) => raw === undefined || acceptedResources.has(normalizeResource(raw));

  /** İstenen kapsamdan tanıdıklarımızı alır; tanımadığımız kapsamlar yok sayılır, sonuç her zaman "mcp". */
  const grantedScope = (_requested?: string) => OAUTH_SCOPE;

  async function issueTokens(grantId: string) {
    const access = generateSecret(OAUTH_ACCESS_PREFIX);
    const refresh = generateSecret(OAUTH_REFRESH_PREFIX);
    await repo.insertOAuthToken(db, {
      tokenHash: access.hash,
      grantId,
      kind: "access",
      resource: urls.resource,
      ttlMs: OAUTH_ACCESS_TTL_MS,
    });
    const refreshRow = await repo.insertOAuthToken(db, {
      tokenHash: refresh.hash,
      grantId,
      kind: "refresh",
      resource: urls.resource,
      ttlMs: OAUTH_REFRESH_TTL_MS,
    });
    return {
      refreshId: refreshRow.id,
      body: {
        access_token: access.token,
        token_type: "Bearer",
        expires_in: Math.floor(OAUTH_ACCESS_TTL_MS / 1000),
        refresh_token: refresh.token,
        scope: OAUTH_SCOPE,
      },
    };
  }

  return {
    urls,

    protectedResourceMetadata() {
      return {
        resource: urls.resource,
        authorization_servers: [urls.issuer],
        bearer_methods_supported: ["header"],
        scopes_supported: [OAUTH_SCOPE],
        resource_name: "MINDCORE",
      };
    },

    authorizationServerMetadata() {
      return {
        issuer: urls.issuer,
        authorization_endpoint: `${urls.issuer}/oauth/authorize`,
        token_endpoint: `${urls.issuer}/oauth/token`,
        registration_endpoint: `${urls.issuer}/oauth/register`,
        revocation_endpoint: `${urls.issuer}/oauth/revoke`,
        response_types_supported: ["code"],
        response_modes_supported: ["query"],
        grant_types_supported: ["authorization_code", "refresh_token"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
        revocation_endpoint_auth_methods_supported: ["none"],
        scopes_supported: [OAUTH_SCOPE],
        authorization_response_iss_parameter_supported: true,
        // Client ID Metadata Documents (draft-ietf-oauth-client-id-metadata-document): client_id bir
        // https adresi olabilir; belge SSRF korumalı alınır (lib/cimd.ts). DCR aynen çalışmaya devam eder.
        client_id_metadata_document_supported: true,
      };
    },

    /** RFC 7591 dinamik istemci kaydı. Yalnızca genel istemciler (gizli anahtar verilmez). */
    async register(body: unknown, ip: string) {
      const parsed = RegisterInput.safeParse(body ?? {});
      if (!parsed.success) throw new OAuthError("invalid_client_metadata", z.prettifyError(parsed.error));
      const m = parsed.data;
      for (const uri of m.redirect_uris) {
        const problem = redirectUriProblem(uri);
        if (problem) throw new OAuthError("invalid_redirect_uri", `redirect_uri geçersiz (${uri}): ${problem}`);
      }
      const grantTypes = m.grant_types ?? ["authorization_code", "refresh_token"];
      // Desteklenmeyen ek türler (ör. device_code) yok sayılır; yanıt gerçekte verilen türleri bildirir (RFC 7591 §3.2.1).
      if (!grantTypes.includes("authorization_code")) {
        throw new OAuthError("invalid_client_metadata", "grant_types authorization_code içermeli");
      }
      if (m.response_types && !m.response_types.includes("code")) {
        throw new OAuthError("invalid_client_metadata", "response_types code içermeli");
      }
      let clientUri: string | null = null;
      if (m.client_uri) {
        try {
          const u = new URL(m.client_uri);
          if (u.protocol === "https:" || u.protocol === "http:") clientUri = u.toString();
        } catch {
          // geçersiz client_uri yok sayılır (yalnızca gösterim amaçlı)
        }
      }
      const name = (m.client_name ?? "").trim() || "Adsız MCP istemcisi";
      // token_endpoint_auth_method ne istenirse istensin genel istemci (none) olarak kaydedilir;
      // RFC 7591 §3.2.1: sunucu değerleri değiştirebilir, istemci yanıttakini kullanır.
      const client = await repo.createOAuthClient(db, {
        clientId: generateClientId(),
        name,
        uri: clientUri,
        redirectUris: m.redirect_uris,
        createdIp: ip,
      });
      return {
        client_id: client.clientId,
        client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
        client_name: client.name,
        ...(client.uri ? { client_uri: client.uri } : {}),
        redirect_uris: client.redirectUris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        scope: OAUTH_SCOPE,
      };
    },

    /**
     * GET /oauth/authorize. Geçersiz client_id/redirect_uri → AuthorizePageError (yönlendirme yok).
     * Diğer hatalar redirect_uri'ye `error` ile döner. Geçerliyse SPA onay sayfasının yolunu döndürür.
     */
    async authorize(q: Record<string, unknown>): Promise<{ location: string }> {
      const clientId = str(q.client_id);
      const redirectUri = str(q.redirect_uri);
      if (!clientId) throw new AuthorizePageError("client_id eksik.");
      const client = await loadClient(clientId);
      if (!client) throw new AuthorizePageError("Bilinmeyen istemci (client_id). Uygulamada bağlantıyı yeniden başlatın.");
      if (!redirectUri) throw new AuthorizePageError("redirect_uri eksik.");
      if (!matchRedirectUri(redirectUri, client.redirectUris) || redirectUriProblem(redirectUri)) {
        throw new AuthorizePageError("redirect_uri bu istemci için kayıtlı değil.");
      }

      const state = str(q.state);
      const fail = (error: string, description: string) => ({
        location: withParams(redirectUri, { error, error_description: description, state, iss: urls.issuer }),
      });

      if (q.response_type !== "code") return fail("unsupported_response_type", "response_type=code olmalı");
      const challenge = str(q.code_challenge);
      if (!challenge || !isValidCodeChallenge(challenge)) return fail("invalid_request", "code_challenge gerekli (PKCE)");
      if (q.code_challenge_method !== "S256") return fail("invalid_request", "code_challenge_method=S256 olmalı");
      if (state && state.length > 1000) return fail("invalid_request", "state çok uzun");
      const resource = str(q.resource);
      if (!resourceOk(resource)) return fail("invalid_target", `resource ${urls.resource} olmalı`);

      const req = await repo.createOAuthRequest(
        db,
        {
          clientId: client.clientId,
          redirectUri,
          codeChallenge: challenge,
          state,
          scope: grantedScope(str(q.scope)),
          resource: urls.resource,
        },
        OAUTH_REQUEST_TTL_MS,
      );
      return { location: `/connect/${req.id}` };
    },

    /** Onay ekranı için isteği getirir ve oturumdaki kullanıcıya bağlar. */
    async getRequest(userId: string, id: string) {
      const r = await repo.claimOAuthRequest(db, id, userId);
      if (!r) throw new RequestInvalid();
      const verified = r.clientKind === "cimd";
      return {
        id: r.id,
        client: { name: r.clientName, ...(r.clientUri ? { uri: r.clientUri } : {}) },
        // CIMD: ad, client_id adresinin alan adında yayımlanan belgeden gelir → alan adı doğrulanmış sayılır.
        // DCR: ad istemcinin kendi beyanıdır (verified: false).
        verified,
        ...(verified ? { clientIdHost: new URL(r.clientId).hostname } : {}),
        redirectHost: redirectHost(r.redirectUri),
        scopes: [OAUTH_SCOPE],
        expiresAt: r.expiresAt,
      };
    },

    async approve(userId: string, id: string) {
      const r = await repo.decideOAuthRequest(db, id, userId);
      if (!r) throw new RequestInvalid();
      const code = generateSecret();
      await repo.createOAuthCode(db, code.hash, {
        requestId: r.id,
        userId,
        clientId: r.clientId,
        redirectUri: r.redirectUri,
        codeChallenge: r.codeChallenge,
        scope: r.scope,
        resource: r.resource,
        expiresAt: new Date(Date.now() + OAUTH_CODE_TTL_MS),
      });
      return { redirectUrl: withParams(r.redirectUri, { code: code.token, state: r.state, iss: urls.issuer }) };
    },

    async deny(userId: string, id: string) {
      const r = await repo.decideOAuthRequest(db, id, userId);
      if (!r) throw new RequestInvalid();
      return {
        redirectUrl: withParams(r.redirectUri, {
          error: "access_denied",
          error_description: "Kullanıcı erişimi reddetti",
          state: r.state,
          iss: urls.issuer,
        }),
      };
    },

    /** POST /oauth/token. `clientIdFromHeader`: Authorization: Basic ile gönderen istemciler için. */
    async token(body: Record<string, unknown>, clientIdFromHeader?: string) {
      const grantType = str(body.grant_type);
      const clientId = str(body.client_id) ?? clientIdFromHeader;
      if (!grantType) throw new OAuthError("invalid_request", "grant_type gerekli");
      if (!resourceOk(str(body.resource))) throw new OAuthError("invalid_target", `resource ${urls.resource} olmalı`);

      if (grantType === "authorization_code") {
        const code = str(body.code);
        const verifier = str(body.code_verifier);
        if (!code || !verifier || !clientId) {
          throw new OAuthError("invalid_request", "code, code_verifier ve client_id gerekli");
        }
        const codeHash = sha256Hex(code);
        const res = await repo.consumeOAuthCode(db, codeHash);
        if (res.status !== "ok") throw new OAuthError("invalid_grant", "Yetki kodu geçersiz, süresi dolmuş veya kullanılmış");
        const c = res.code;
        if (c.clientId !== clientId) throw new OAuthError("invalid_grant", "Kod bu istemciye verilmedi");
        const redirectUri = str(body.redirect_uri);
        if (redirectUri !== undefined && redirectUri !== c.redirectUri) {
          throw new OAuthError("invalid_grant", "redirect_uri yetki isteğindekiyle aynı değil");
        }
        if (!verifyPkce(verifier, c.codeChallenge)) throw new OAuthError("invalid_grant", "PKCE doğrulaması başarısız");
        const user = await repo.findUserById(db, c.userId);
        if (!user || user.status !== "active") throw new OAuthError("invalid_grant", "Hesap etkin değil");

        const grant = await repo.upsertOAuthGrant(db, {
          userId: c.userId,
          clientId: c.clientId,
          scope: c.scope,
          resource: c.resource,
        });
        await repo.linkOAuthCodeGrant(db, codeHash, grant.id);
        return (await issueTokens(grant.id)).body;
      }

      if (grantType === "refresh_token") {
        const refreshToken = str(body.refresh_token);
        if (!refreshToken) throw new OAuthError("invalid_request", "refresh_token gerekli");
        const t = await repo.findOAuthToken(db, sha256Hex(refreshToken));
        if (!t || t.kind !== "refresh") throw new OAuthError("invalid_grant", "Yenileme belirteci geçersiz");
        if (clientId && clientId !== t.clientId) throw new OAuthError("invalid_grant", "Belirteç bu istemciye verilmedi");
        if (t.grantRevoked) throw new OAuthError("invalid_grant", "Bağlantı iptal edilmiş");
        if (t.revoked) {
          // Dönüşümle değiştirilmiş belirteç yeniden kullanıldı: çalınmış olabilir, izin tümden iptal.
          if (t.rotated) await repo.revokeOAuthGrant(db, t.grantId);
          throw new OAuthError("invalid_grant", "Yenileme belirteci geçersiz");
        }
        if (t.expired) throw new OAuthError("invalid_grant", "Yenileme belirtecinin süresi dolmuş");
        const user = await repo.findUserById(db, t.userId);
        if (!user || user.status !== "active") throw new OAuthError("invalid_grant", "Hesap etkin değil");

        // Yarışta kaybeden taraf da yeniden kullanım sayılır.
        if (!(await repo.revokeOAuthToken(db, t.id))) {
          await repo.revokeOAuthGrant(db, t.grantId);
          throw new OAuthError("invalid_grant", "Yenileme belirteci geçersiz");
        }
        const issued = await issueTokens(t.grantId);
        await repo.setOAuthTokenReplacedBy(db, t.id, issued.refreshId);
        return issued.body;
      }

      throw new OAuthError("unsupported_grant_type", "Desteklenen: authorization_code, refresh_token");
    },

    /** RFC 7009: bilinmeyen/başka istemcinin belirteci için de 200 döner (bilgi sızdırmaz). */
    async revoke(body: Record<string, unknown>, clientIdFromHeader?: string) {
      const token = str(body.token);
      if (!token) throw new OAuthError("invalid_request", "token gerekli");
      const clientId = str(body.client_id) ?? clientIdFromHeader;
      const t = await repo.findOAuthToken(db, sha256Hex(token));
      if (!t || (clientId && clientId !== t.clientId)) return;
      // Yenileme belirteci iptali tüm bağlantıyı kapatır (RFC 7009 §2.1: aynı izne bağlı erişim belirteçleri de).
      if (t.kind === "refresh") await repo.revokeOAuthGrant(db, t.grantId);
      else await repo.revokeOAuthToken(db, t.id);
    },

    listGrants: (userId: string) => repo.listUserOAuthGrants(db, userId),

    async revokeGrant(userId: string, grantId: string) {
      if (!(await repo.revokeUserOAuthGrant(db, userId, grantId))) throw new NotFound("Bağlantı bulunamadı");
    },
  };
}

class RequestInvalid extends AppError {
  constructor() {
    super(404, "oauth_request_invalid", "Bağlantı isteği bulunamadı veya süresi doldu; uygulamadan yeniden başlatın.");
  }
}

function redirectHost(uri: string): string {
  try {
    const u = new URL(uri);
    return u.host || `${u.protocol}//`;
  } catch {
    return uri;
  }
}
