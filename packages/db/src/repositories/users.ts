import type { AccessContext, OrgRole, TeamRole } from "@mindcore/core";
import type { Db } from "../pool.ts";

/** pending/rejected: kendi kendine kayıt (007_self_signup.sql, docs/WEB-API.md). */
export type UserStatus = "invited" | "active" | "suspended" | "pending" | "rejected";

/** Dışarıya verilen kullanıcı nesnesi. password_hash asla buraya girmez. */
export interface User {
  id: string;
  email: string;
  displayName: string;
  status: UserStatus;
  isAdmin: boolean;
  createdAt: Date;
  lastLoginAt: Date | null;
}

export const mapUser = (r: any): User => ({
  id: r.id,
  email: r.email,
  displayName: r.display_name,
  status: r.status,
  isAdmin: r.is_admin,
  createdAt: r.created_at,
  lastLoginAt: r.last_login_at ?? null,
});

export async function createUser(
  db: Db,
  email: string,
  displayName: string,
  opts: { status?: UserStatus; isAdmin?: boolean } = {},
): Promise<User> {
  const { rows } = await db.query(
    "INSERT INTO users(email, display_name, status, is_admin) VALUES ($1, $2, $3, $4) RETURNING *",
    [email, displayName, opts.status ?? "active", opts.isAdmin ?? false],
  );
  return mapUser(rows[0]);
}

export async function findUserByEmail(
  db: Db,
  email: string,
): Promise<User | null> {
  const { rows } = await db.query(
    "SELECT * FROM users WHERE email = $1",
    [email],
  );
  return rows[0] ? mapUser(rows[0]) : null;
}

export async function findUserById(db: Db, id: string): Promise<User | null> {
  const { rows } = await db.query("SELECT * FROM users WHERE id = $1", [id]);
  return rows[0] ? mapUser(rows[0]) : null;
}

/** Giriş ve şifre değişikliği için: kullanıcı + şifre özeti (yalnızca servis katmanında kullanılır). */
export async function findUserCredentials(
  db: Db,
  by: { email: string } | { id: string },
): Promise<{ user: User; passwordHash: string | null } | null> {
  const { rows } =
    "email" in by
      ? await db.query("SELECT * FROM users WHERE email = $1", [by.email])
      : await db.query("SELECT * FROM users WHERE id = $1", [by.id]);
  return rows[0] ? { user: mapUser(rows[0]), passwordHash: rows[0].password_hash ?? null } : null;
}

export async function setUserPassword(db: Db, userId: string, passwordHash: string): Promise<void> {
  await db.query("UPDATE users SET password_hash = $2 WHERE id = $1", [userId, passwordHash]);
}

export async function touchUserLogin(db: Db, userId: string): Promise<User> {
  const { rows } = await db.query("UPDATE users SET last_login_at = now() WHERE id = $1 RETURNING *", [userId]);
  return mapUser(rows[0]);
}

/** Verilen alanları günceller (undefined olanlar değişmez). */
export async function updateUser(
  db: Db,
  userId: string,
  patch: { displayName?: string; status?: UserStatus; isAdmin?: boolean },
): Promise<User | null> {
  const { rows } = await db.query(
    `UPDATE users SET
       display_name = COALESCE($2, display_name),
       status       = COALESCE($3, status),
       is_admin     = COALESCE($4, is_admin)
     WHERE id = $1 RETURNING *`,
    [userId, patch.displayName ?? null, patch.status ?? null, patch.isAdmin ?? null],
  );
  return rows[0] ? mapUser(rows[0]) : null;
}

/** Etkin (askıda olmayan, daveti kabul etmiş) platform yöneticisi sayısı. */
export async function countActiveAdmins(db: Db): Promise<number> {
  const { rows } = await db.query("SELECT count(*)::int AS n FROM users WHERE is_admin AND status = 'active'");
  return rows[0].n;
}

/**
 * Yönetici güncellemesini "son etkin admin" korumasıyla atomik yapar: etkin adminler
 * FOR UPDATE ile kilitlenir, sayım ve güncelleme aynı transaction'da yapılır. Böylece iki
 * yönetici aynı anda birbirini düşürse bile en az bir etkin admin kalır.
 * Değişiklik son etkin admini kaldıracaksa "last_admin", kullanıcı yoksa null döner.
 */
export async function updateUserKeepingAdmin(
  db: Db,
  userId: string,
  patch: { displayName?: string; status?: UserStatus; isAdmin?: boolean },
): Promise<User | null | "last_admin"> {
  const removesAdmin = patch.isAdmin === false || patch.status === "suspended";
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    if (removesAdmin) {
      const { rows } = await client.query(
        "SELECT id FROM users WHERE is_admin AND status = 'active' ORDER BY id FOR UPDATE",
      );
      if (rows.length <= 1 && rows.some((r) => r.id === userId)) {
        await client.query("ROLLBACK");
        return "last_admin";
      }
    }
    const user = await updateUser(client as unknown as Db, userId, patch);
    await client.query("COMMIT");
    return user;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Yönetim paneli listesi: kullanıcı + etkin anahtar, hafıza ve uygulama bağlantısı (OAuth izni) sayısı.
 * lastSeenAt: son giriş, web oturumu etkinliği, OAuth izni ve API anahtarı kullanımının en yenisi.
 */
export async function listUsersWithCounts(db: Db) {
  const { rows } = await db.query(
    `SELECT u.*,
       (SELECT count(*)::int FROM api_keys k WHERE k.user_id = u.id AND k.revoked_at IS NULL) AS api_key_count,
       (SELECT count(*)::int FROM memories m WHERE m.owner_user_id = u.id AND m.deleted_at IS NULL) AS memory_count,
       (SELECT count(*)::int FROM oauth_grants g WHERE g.user_id = u.id AND g.revoked_at IS NULL) AS oauth_grant_count,
       GREATEST(
         u.last_login_at,
         (SELECT max(s.last_seen_at) FROM web_sessions s WHERE s.user_id = u.id),
         (SELECT max(g.last_used_at) FROM oauth_grants g WHERE g.user_id = u.id),
         (SELECT max(k.last_used_at) FROM api_keys k WHERE k.user_id = u.id)
       ) AS last_seen_at
     FROM users u ORDER BY u.created_at`,
  );
  return rows.map((r) => ({
    ...mapUser(r),
    apiKeyCount: r.api_key_count as number,
    /** Eski API anahtarları (MCP artık OAuth ile bağlanır); apiKeyCount ile aynı değer. */
    legacyApiKeyCount: r.api_key_count as number,
    memoryCount: r.memory_count as number,
    oauthGrantCount: r.oauth_grant_count as number,
    lastSeenAt: (r.last_seen_at as Date | null) ?? null,
  }));
}

/** Platform geneli sayılar (yönetim paneli). */
export async function platformStats(db: Db) {
  const { rows } = await db.query(
    `SELECT
       (SELECT count(*)::int FROM users) AS total,
       (SELECT count(*)::int FROM users WHERE status = 'active') AS active,
       (SELECT count(*)::int FROM users WHERE status = 'invited') AS invited,
       (SELECT count(*)::int FROM users WHERE status = 'suspended') AS suspended,
       (SELECT count(*)::int FROM users WHERE status = 'pending') AS pending,
       (SELECT count(*)::int FROM users WHERE status = 'rejected') AS rejected,
       (SELECT count(*)::int FROM users WHERE is_admin) AS admins,
       (SELECT count(*)::int FROM organizations) AS orgs,
       (SELECT count(*)::int FROM projects) AS projects,
       (SELECT count(*)::int FROM memories WHERE deleted_at IS NULL) AS memories,
       (SELECT count(*)::int FROM api_keys WHERE revoked_at IS NULL) AS api_keys,
       (SELECT count(*)::int FROM oauth_grants WHERE revoked_at IS NULL) AS oauth_grants,
       (SELECT count(DISTINCT user_id)::int FROM oauth_grants WHERE revoked_at IS NULL) AS connected_users`,
  );
  const r = rows[0];
  return {
    users: {
      total: r.total,
      active: r.active,
      invited: r.invited,
      suspended: r.suspended,
      pending: r.pending,
      rejected: r.rejected,
      admins: r.admins,
    },
    orgs: r.orgs,
    projects: r.projects,
    memories: r.memories,
    apiKeys: r.api_keys,
    /** Etkin MCP OAuth izinleri (bağlı uygulamalar) ve en az bir bağlantısı olan kullanıcı sayısı. */
    oauthGrants: r.oauth_grants,
    connectedUsers: r.connected_users,
  };
}

export async function insertApiKey(
  db: Db,
  userId: string,
  name: string,
  keyPrefix: string,
  keyHash: string,
): Promise<{ id: string }> {
  const { rows } = await db.query(
    `INSERT INTO api_keys(user_id, name, key_prefix, key_hash)
     VALUES ($1, $2, $3, $4)
     RETURNING id`,
    [userId, name, keyPrefix, keyHash],
  );
  return { id: rows[0].id };
}

/** Geçerli API anahtarının sahibini bulur ve son kullanım zamanını günceller. */
export async function findUserByApiKeyHash(
  db: Db,
  keyHash: string,
): Promise<User | null> {
  const { rows } = await db.query(
    `WITH k AS (
       UPDATE api_keys
       SET last_used_at = now()
       WHERE key_hash = $1 AND revoked_at IS NULL
       RETURNING user_id
     )
     SELECT u.* FROM users u JOIN k ON k.user_id = u.id`,
    [keyHash],
  );
  return rows[0] ? mapUser(rows[0]) : null;
}

/** API anahtarını iptal eder. */
export async function revokeApiKey(
  db: Db,
  userId: string,
  keyId: string,
): Promise<boolean> {
  const { rows } = await db.query(
    `UPDATE api_keys
     SET revoked_at = now()
     WHERE id = $1
       AND user_id = $2
       AND revoked_at IS NULL
     RETURNING id`,
    [keyId, userId],
  );

  return rows.length > 0;
}

/** Kullanıcının tüm etkin API anahtarlarını iptal eder (şifre sıfırlamada). İptal edilen sayıyı döner. */
export async function revokeUserApiKeys(db: Db, userId: string): Promise<number> {
  const { rowCount } = await db.query(
    "UPDATE api_keys SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL",
    [userId],
  );
  return rowCount ?? 0;
}

export async function listApiKeys(db: Db, userId: string) {
  const { rows } = await db.query(
    `SELECT id, name, key_prefix, created_at, last_used_at, revoked_at
     FROM api_keys
     WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId],
  );

  return rows.map((r) => ({
    id: r.id as string,
    name: r.name as string,
    keyPrefix: r.key_prefix as string,
    createdAt: r.created_at as Date,
    lastUsedAt: r.last_used_at as Date | null,
    revokedAt: r.revoked_at as Date | null,
  }));
}

/** Kullanıcının tüm organizasyon ve takım üyeliklerini yükler. */
export async function loadAccessContext(
  db: Db,
  userId: string,
): Promise<AccessContext> {
  const { rows } = await db.query(
    `SELECT 'org' AS kind, org_id AS id, NULL::uuid AS org_id, role
     FROM org_members
     WHERE user_id = $1

     UNION ALL

     SELECT 'team', tm.team_id, t.org_id, tm.role
     FROM team_members tm
     JOIN teams t ON t.id = tm.team_id
     WHERE tm.user_id = $1`,
    [userId],
  );

  const orgs = new Map<string, OrgRole>();
  const teams = new Map<string, { orgId: string; role: TeamRole }>();

  for (const r of rows) {
    if (r.kind === "org") {
      orgs.set(r.id, r.role);
    } else {
      teams.set(r.id, { orgId: r.org_id, role: r.role });
    }
  }

  return { userId, orgs, teams };
}
