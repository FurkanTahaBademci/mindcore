import type { Db } from "../pool.ts";

/**
 * Yönetim paneli "Bağlantılar": tüm kullanıcıların etkin MCP OAuth izinleri ve eski API anahtarları.
 * Belirteç değerleri ya da özetleri asla seçilmez.
 */

export interface AdminConnection {
  grantId: string;
  user: { id: string; email: string; displayName: string };
  client: {
    clientId: string;
    name: string;
    uri: string | null;
    redirectUris: string[];
    kind: "dcr" | "cimd";
    registeredAt: Date;
  };
  scope: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  /** Etkin yenileme belirtecinin en geç bitişi (yoksa null: istemci yeniden onay ister). */
  refreshExpiresAt: Date | null;
}

export async function listAdminConnections(
  db: Db,
  opts: { userId?: string; clientQuery?: string; limit: number; after?: { createdAt: Date; id: string } },
): Promise<AdminConnection[]> {
  const params: unknown[] = [];
  const where = ["g.revoked_at IS NULL"];
  if (opts.userId) {
    params.push(opts.userId);
    where.push(`g.user_id = $${params.length}::uuid`);
  }
  if (opts.clientQuery) {
    params.push(`%${opts.clientQuery.replace(/[\\%_]/g, (m) => `\\${m}`)}%`);
    where.push(`(c.name ILIKE $${params.length} OR c.client_id ILIKE $${params.length})`);
  }
  if (opts.after) {
    params.push(opts.after.createdAt, opts.after.id);
    where.push(`(g.created_at, g.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
  }
  params.push(opts.limit);
  const { rows } = await db.query(
    `SELECT g.id, g.scope, g.created_at, g.last_used_at,
            u.id AS user_id, u.email, u.display_name,
            c.client_id, c.name AS client_name, c.uri AS client_uri, c.redirect_uris,
            c.kind AS client_kind, c.created_at AS client_created_at,
            (SELECT max(t.expires_at) FROM oauth_tokens t
              WHERE t.grant_id = g.id AND t.kind = 'refresh' AND t.revoked_at IS NULL AND t.expires_at > now())
              AS refresh_expires_at
     FROM oauth_grants g
     JOIN users u ON u.id = g.user_id
     JOIN oauth_clients c ON c.client_id = g.client_id
     WHERE ${where.join(" AND ")}
     ORDER BY g.created_at DESC, g.id DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows.map((r) => ({
    grantId: r.id,
    user: { id: r.user_id, email: r.email, displayName: r.display_name },
    client: {
      clientId: r.client_id,
      name: r.client_name,
      uri: r.client_uri ?? null,
      redirectUris: r.redirect_uris ?? [],
      kind: r.client_kind ?? "dcr",
      registeredAt: r.client_created_at,
    },
    scope: r.scope,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at ?? null,
    refreshExpiresAt: r.refresh_expires_at ?? null,
  }));
}

/** Etkin izni (kullanıcıyla) döndürür; yoksa ya da iptal edilmişse null. */
export async function findActiveOAuthGrant(
  db: Db,
  grantId: string,
): Promise<{ id: string; userId: string; clientId: string; clientName: string } | null> {
  const { rows } = await db.query(
    `SELECT g.id, g.user_id, g.client_id, c.name AS client_name
     FROM oauth_grants g JOIN oauth_clients c ON c.client_id = g.client_id
     WHERE g.id = $1 AND g.revoked_at IS NULL`,
    [grantId],
  );
  const r = rows[0];
  return r ? { id: r.id, userId: r.user_id, clientId: r.client_id, clientName: r.client_name } : null;
}

export interface AdminApiKey {
  id: string;
  user: { id: string; email: string; displayName: string };
  name: string;
  keyPrefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
}

/** Etkin (iptal edilmemiş) eski API anahtarları; özet hiç seçilmez. */
export async function listAdminApiKeys(db: Db, opts: { userId?: string; limit: number }): Promise<AdminApiKey[]> {
  const params: unknown[] = [];
  const where = ["k.revoked_at IS NULL"];
  if (opts.userId) {
    params.push(opts.userId);
    where.push(`k.user_id = $${params.length}::uuid`);
  }
  params.push(opts.limit);
  const { rows } = await db.query(
    `SELECT k.id, k.name, k.key_prefix, k.created_at, k.last_used_at, u.id AS user_id, u.email, u.display_name
     FROM api_keys k JOIN users u ON u.id = k.user_id
     WHERE ${where.join(" AND ")}
     ORDER BY k.created_at DESC, k.id DESC
     LIMIT $${params.length}`,
    params,
  );
  return rows.map((r) => ({
    id: r.id,
    user: { id: r.user_id, email: r.email, displayName: r.display_name },
    name: r.name,
    keyPrefix: r.key_prefix,
    createdAt: r.created_at,
    lastUsedAt: r.last_used_at ?? null,
  }));
}
