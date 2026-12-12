
import type { AccessContext, OrgRole, TeamRole } from "@mindcore/core";
import type { Db } from "../pool.ts";

export interface User {
  id: string;
  email: string;
  displayName: string;
  createdAt: Date;
}

const mapUser = (r: any): User => ({
  id: r.id,
  email: r.email,
  displayName: r.display_name,
  createdAt: r.created_at,
});

export async function createUser(
  db: Db,
  email: string,
  displayName: string,
): Promise<User> {
  const { rows } = await db.query(
    "INSERT INTO users(email, display_name) VALUES ($1, $2) RETURNING *",
    [email, displayName],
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
    `UPDATE api_keys
     SET last_used_at = now()
     WHERE key_hash = $1 AND revoked_at IS NULL
     RETURNING (
       SELECT row_to_json(u)
       FROM users u
       WHERE u.id = api_keys.user_id
     ) AS user`,
    [keyHash],
  );
  return rows[0]?.user ? mapUser(rows[0].user) : null;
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
