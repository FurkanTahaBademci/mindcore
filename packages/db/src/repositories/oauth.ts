import type { Db } from "../pool.ts";
import { mapUser, type User } from "./users.ts";

/**
 * OAuth 2.1 yetkilendirme sunucusu kayıtları (docs/MCP-OAUTH.md). Kod ve belirteçlerin
 * yalnızca SHA-256 özetleri gelir; düz metin bu katmana hiç girmez.
 */

export interface OAuthClient {
  clientId: string;
  name: string;
  uri: string | null;
  redirectUris: string[];
  /** 'dcr': dinamik kayıt (mcc_…); 'cimd': client_id = üst veri belgesi adresi. */
  kind: "dcr" | "cimd";
  createdAt: Date;
}

const mapClient = (r: any): OAuthClient => ({
  clientId: r.client_id,
  name: r.name,
  uri: r.uri ?? null,
  redirectUris: r.redirect_uris,
  kind: r.kind ?? "dcr",
  createdAt: r.created_at,
});

export async function createOAuthClient(
  db: Db,
  c: { clientId: string; name: string; uri?: string | null; redirectUris: string[]; createdIp?: string },
): Promise<OAuthClient> {
  const { rows } = await db.query(
    `INSERT INTO oauth_clients(client_id, name, uri, redirect_uris, created_ip)
     VALUES ($1, $2, $3, $4, $5) RETURNING *`,
    [c.clientId, c.name, c.uri ?? null, c.redirectUris, c.createdIp ?? null],
  );
  return mapClient(rows[0]);
}

/**
 * Client ID Metadata Document ile gelen istemciyi kaydeder ya da belgeden günceller.
 * Yalnızca 'cimd' kayıtları güncellenir (bir DCR kaydının üzerine asla yazılmaz).
 */
export async function upsertCimdOAuthClient(
  db: Db,
  c: { clientId: string; name: string; uri?: string | null; redirectUris: string[] },
): Promise<OAuthClient | null> {
  const { rows } = await db.query(
    `INSERT INTO oauth_clients(client_id, name, uri, redirect_uris, kind, metadata_fetched_at)
     VALUES ($1, $2, $3, $4, 'cimd', now())
     ON CONFLICT (client_id) DO UPDATE
       SET name = EXCLUDED.name, uri = EXCLUDED.uri, redirect_uris = EXCLUDED.redirect_uris,
           metadata_fetched_at = now()
       WHERE oauth_clients.kind = 'cimd'
     RETURNING *`,
    [c.clientId, c.name, c.uri ?? null, c.redirectUris],
  );
  return rows[0] ? mapClient(rows[0]) : null;
}

export async function findOAuthClient(db: Db, clientId: string): Promise<OAuthClient | null> {
  const { rows } = await db.query("SELECT * FROM oauth_clients WHERE client_id = $1", [clientId]);
  return rows[0] ? mapClient(rows[0]) : null;
}

// Bekleyen yetki istekleri ---------------------------------------------------

export interface OAuthRequest {
  id: string;
  clientId: string;
  clientName: string;
  clientUri: string | null;
  clientKind: "dcr" | "cimd";
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  scope: string;
  resource: string;
  userId: string | null;
  expiresAt: Date;
}

const mapRequest = (r: any): OAuthRequest => ({
  id: r.id,
  clientId: r.client_id,
  clientName: r.client_name,
  clientUri: r.client_uri ?? null,
  clientKind: r.client_kind ?? "dcr",
  redirectUri: r.redirect_uri,
  codeChallenge: r.code_challenge,
  state: r.state ?? null,
  scope: r.scope,
  resource: r.resource,
  userId: r.user_id ?? null,
  expiresAt: r.expires_at,
});

export async function createOAuthRequest(
  db: Db,
  r: { clientId: string; redirectUri: string; codeChallenge: string; state?: string; scope: string; resource: string },
  ttlMs: number,
): Promise<{ id: string }> {
  // Fırsatçı temizlik: bir günden eski, süresi dolmuş istekler.
  await db.query("DELETE FROM oauth_requests WHERE expires_at < now() - interval '1 day'");
  const { rows } = await db.query(
    `INSERT INTO oauth_requests(client_id, redirect_uri, code_challenge, state, scope, resource, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7)) RETURNING id`,
    [r.clientId, r.redirectUri, r.codeChallenge, r.state ?? null, r.scope, r.resource, ttlMs / 1000],
  );
  return { id: rows[0].id };
}

/**
 * Karar verilmemiş, süresi dolmamış isteği kullanıcıya bağlar (henüz bağlı değilse) ve döndürür.
 * Başka bir kullanıcıya bağlıysa null (dışarıya "yok" gibi görünür).
 */
export async function claimOAuthRequest(db: Db, id: string, userId: string): Promise<OAuthRequest | null> {
  const { rows } = await db.query(
    `WITH r AS (
       UPDATE oauth_requests SET user_id = $2
       WHERE id = $1 AND (user_id IS NULL OR user_id = $2) AND decided_at IS NULL AND expires_at > now()
       RETURNING *
     )
     SELECT r.*, c.name AS client_name, c.uri AS client_uri, c.kind AS client_kind
     FROM r JOIN oauth_clients c ON c.client_id = r.client_id`,
    [id, userId],
  );
  return rows[0] ? mapRequest(rows[0]) : null;
}

/** İsteği karara bağlar (tek seferlik). Yalnızca bağlı olduğu (veya bağlanmamışsa çağıran) kullanıcı yapabilir. */
export async function decideOAuthRequest(db: Db, id: string, userId: string): Promise<OAuthRequest | null> {
  const { rows } = await db.query(
    `WITH r AS (
       UPDATE oauth_requests SET user_id = $2, decided_at = now()
       WHERE id = $1 AND (user_id IS NULL OR user_id = $2) AND decided_at IS NULL AND expires_at > now()
       RETURNING *
     )
     SELECT r.*, c.name AS client_name, c.uri AS client_uri, c.kind AS client_kind
     FROM r JOIN oauth_clients c ON c.client_id = r.client_id`,
    [id, userId],
  );
  return rows[0] ? mapRequest(rows[0]) : null;
}

// Yetki kodları --------------------------------------------------------------

export interface OAuthCode {
  userId: string;
  clientId: string;
  redirectUri: string;
  codeChallenge: string;
  scope: string;
  resource: string;
  expiresAt: Date;
}

export async function createOAuthCode(
  db: Db,
  codeHash: string,
  c: OAuthCode & { requestId: string },
): Promise<void> {
  await db.query(
    `INSERT INTO oauth_codes(code_hash, request_id, user_id, client_id, redirect_uri, code_challenge, scope, resource, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [codeHash, c.requestId, c.userId, c.clientId, c.redirectUri, c.codeChallenge, c.scope, c.resource, c.expiresAt],
  );
}

/**
 * Kodu tek seferlik tüketir. Daha önce kullanılmışsa `reused` döner ve o koddan verilmiş izin
 * iptal edilir (OAuth 2.1 §4.1.3). Süresi dolmuşsa da tüketilir ama `expired` döner.
 */
export async function consumeOAuthCode(
  db: Db,
  codeHash: string,
): Promise<{ status: "ok"; code: OAuthCode } | { status: "expired" | "reused" | "unknown" }> {
  const { rows } = await db.query(
    `UPDATE oauth_codes SET used_at = now() WHERE code_hash = $1 AND used_at IS NULL
     RETURNING *, expires_at > now() AS live`,
    [codeHash],
  );
  const r = rows[0];
  if (r) {
    if (!r.live) return { status: "expired" };
    return {
      status: "ok",
      code: {
        userId: r.user_id,
        clientId: r.client_id,
        redirectUri: r.redirect_uri,
        codeChallenge: r.code_challenge,
        scope: r.scope,
        resource: r.resource,
        expiresAt: r.expires_at,
      },
    };
  }
  const { rows: used } = await db.query("SELECT grant_id FROM oauth_codes WHERE code_hash = $1", [codeHash]);
  if (!used[0]) return { status: "unknown" };
  if (used[0].grant_id) await revokeOAuthGrant(db, used[0].grant_id);
  return { status: "reused" };
}

export async function linkOAuthCodeGrant(db: Db, codeHash: string, grantId: string): Promise<void> {
  await db.query("UPDATE oauth_codes SET grant_id = $2 WHERE code_hash = $1", [codeHash, grantId]);
}

// İzinler ve belirteçler -------------------------------------------------------

/** (Kullanıcı, istemci) için etkin izni döndürür; yoksa oluşturur. */
export async function upsertOAuthGrant(
  db: Db,
  g: { userId: string; clientId: string; scope: string; resource: string },
): Promise<{ id: string }> {
  const existing = await db.query(
    "SELECT id FROM oauth_grants WHERE user_id = $1 AND client_id = $2 AND revoked_at IS NULL",
    [g.userId, g.clientId],
  );
  if (existing.rows[0]) return { id: existing.rows[0].id };
  const { rows } = await db.query(
    `INSERT INTO oauth_grants(user_id, client_id, scope, resource) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, client_id) WHERE revoked_at IS NULL DO UPDATE SET scope = EXCLUDED.scope
     RETURNING id`,
    [g.userId, g.clientId, g.scope, g.resource],
  );
  return { id: rows[0].id };
}

export async function insertOAuthToken(
  db: Db,
  t: { tokenHash: string; grantId: string; kind: "access" | "refresh"; resource: string; ttlMs: number },
): Promise<{ id: string; expiresAt: Date }> {
  const { rows } = await db.query(
    `INSERT INTO oauth_tokens(token_hash, grant_id, kind, resource, expires_at)
     VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5)) RETURNING id, expires_at`,
    [t.tokenHash, t.grantId, t.kind, t.resource, t.ttlMs / 1000],
  );
  return { id: rows[0].id, expiresAt: rows[0].expires_at };
}

export interface OAuthTokenRecord {
  id: string;
  kind: "access" | "refresh";
  grantId: string;
  clientId: string;
  userId: string;
  scope: string;
  resource: string;
  expired: boolean;
  revoked: boolean;
  /** Dönüşümle yenisiyle değiştirilmiş (yeniden kullanım tespiti için). */
  rotated: boolean;
  grantRevoked: boolean;
}

export async function findOAuthToken(db: Db, tokenHash: string): Promise<OAuthTokenRecord | null> {
  const { rows } = await db.query(
    `SELECT t.id, t.kind, t.grant_id, t.resource, t.expires_at <= now() AS expired,
            t.revoked_at IS NOT NULL AS revoked, t.replaced_by IS NOT NULL AS rotated,
            g.client_id, g.user_id, g.scope, g.revoked_at IS NOT NULL AS grant_revoked
     FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id
     WHERE t.token_hash = $1`,
    [tokenHash],
  );
  const r = rows[0];
  return r
    ? {
        id: r.id,
        kind: r.kind,
        grantId: r.grant_id,
        clientId: r.client_id,
        userId: r.user_id,
        scope: r.scope,
        resource: r.resource,
        expired: r.expired,
        revoked: r.revoked,
        rotated: r.rotated,
        grantRevoked: r.grant_revoked,
      }
    : null;
}

/** Belirteci iptal eder; zaten iptal edilmişse false (dönüşüm yarışında kaybeden taraf). */
export async function revokeOAuthToken(db: Db, tokenId: string, replacedBy?: string): Promise<boolean> {
  const { rowCount } = await db.query(
    "UPDATE oauth_tokens SET revoked_at = now(), replaced_by = $2 WHERE id = $1 AND revoked_at IS NULL",
    [tokenId, replacedBy ?? null],
  );
  return (rowCount ?? 0) > 0;
}

export async function setOAuthTokenReplacedBy(db: Db, tokenId: string, replacedBy: string): Promise<void> {
  await db.query("UPDATE oauth_tokens SET replaced_by = $2 WHERE id = $1", [tokenId, replacedBy]);
}

/**
 * /mcp için erişim belirtecini doğrular: tür access, süresi dolmamış, iptal edilmemiş, izin etkin,
 * kaynak (audience) eşleşiyor. Kullanıcıyı durumundan bağımsız döndürür (askı kontrolü çağırandadır).
 */
export async function findUserByOAuthAccessToken(db: Db, tokenHash: string, resource: string): Promise<User | null> {
  const { rows } = await db.query(
    `WITH t AS (
       SELECT g.id AS grant_id, g.user_id, g.client_id, g.last_used_at
       FROM oauth_tokens t JOIN oauth_grants g ON g.id = t.grant_id
       WHERE t.token_hash = $1 AND t.kind = 'access' AND t.revoked_at IS NULL AND t.expires_at > now()
         AND g.revoked_at IS NULL AND t.resource = $2
     ), touch AS (
       UPDATE oauth_grants SET last_used_at = now()
       WHERE id IN (SELECT grant_id FROM t WHERE last_used_at IS NULL OR last_used_at < now() - interval '1 minute')
       RETURNING client_id
     ), touch_client AS (
       UPDATE oauth_clients SET last_used_at = now() WHERE client_id IN (SELECT client_id FROM touch)
     )
     SELECT u.* FROM users u JOIN t ON t.user_id = u.id`,
    [tokenHash, resource],
  );
  return rows[0] ? mapUser(rows[0]) : null;
}

/** İzni ve ona bağlı tüm belirteçleri iptal eder. */
export async function revokeOAuthGrant(db: Db, grantId: string): Promise<void> {
  await db.query("UPDATE oauth_grants SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL", [grantId]);
  await db.query("UPDATE oauth_tokens SET revoked_at = now() WHERE grant_id = $1 AND revoked_at IS NULL", [grantId]);
}

/** Kullanıcının kendi iznini iptal eder; izin onun değilse veya zaten iptalse false. */
export async function revokeUserOAuthGrant(db: Db, userId: string, grantId: string): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT id FROM oauth_grants WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL",
    [grantId, userId],
  );
  if (!rows[0]) return false;
  await revokeOAuthGrant(db, grantId);
  return true;
}

/**
 * Kullanıcının tüm OAuth izinlerini ve belirteçlerini iptal eder (hesap askıya alma, şifre
 * sıfırlama/değişikliği gibi güvenlik olaylarında kullanılır).
 */
export async function revokeAllOAuthGrantsForUser(db: Db, userId: string): Promise<void> {
  await db.query(
    `UPDATE oauth_tokens SET revoked_at = now()
     WHERE revoked_at IS NULL AND grant_id IN (SELECT id FROM oauth_grants WHERE user_id = $1)`,
    [userId],
  );
  await db.query("UPDATE oauth_grants SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
}

export async function listUserOAuthGrants(db: Db, userId: string) {
  const { rows } = await db.query(
    `SELECT g.id, g.created_at, g.last_used_at, c.name AS client_name
     FROM oauth_grants g JOIN oauth_clients c ON c.client_id = g.client_id
     WHERE g.user_id = $1 AND g.revoked_at IS NULL
     ORDER BY g.created_at DESC`,
    [userId],
  );
  return rows.map((r) => ({
    id: r.id as string,
    client: { name: r.client_name as string },
    createdAt: r.created_at as Date,
    lastUsedAt: (r.last_used_at as Date | null) ?? null,
  }));
}
