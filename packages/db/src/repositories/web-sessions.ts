import type { Db } from "../pool.ts";
import { mapUser, type User } from "./users.ts";

export async function createWebSession(
  db: Db,
  userId: string,
  tokenHash: string,
  ttlMs: number,
  meta: { userAgent?: string; ip?: string } = {},
): Promise<{ id: string; expiresAt: Date }> {
  const { rows } = await db.query(
    `INSERT INTO web_sessions(token_hash, user_id, expires_at, user_agent, ip)
     VALUES ($1, $2, now() + make_interval(secs => $3), $4, $5)
     RETURNING id, expires_at`,
    [tokenHash, userId, ttlMs / 1000, meta.userAgent ?? null, meta.ip ?? null],
  );
  return { id: rows[0].id, expiresAt: rows[0].expires_at };
}

/** Geçerli (iptal edilmemiş, süresi dolmamış) oturumu ve sahibini bulur. */
export async function findWebSession(
  db: Db,
  tokenHash: string,
): Promise<{ sessionId: string; lastSeenAt: Date; user: User } | null> {
  const { rows } = await db.query(
    `SELECT s.id AS s_id, s.last_seen_at AS s_last_seen_at, u.*
     FROM web_sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()`,
    [tokenHash],
  );
  const r = rows[0];
  return r ? { sessionId: r.s_id, lastSeenAt: new Date(r.s_last_seen_at), user: mapUser(r) } : null;
}

/** Kayan süre: son görülme zamanını ve bitişi ileri alır. */
export async function touchWebSession(db: Db, sessionId: string, ttlMs: number): Promise<void> {
  await db.query(
    `UPDATE web_sessions SET last_seen_at = now(), expires_at = now() + make_interval(secs => $2)
     WHERE id = $1 AND revoked_at IS NULL`,
    [sessionId, ttlMs / 1000],
  );
}

export async function revokeWebSession(db: Db, sessionId: string): Promise<void> {
  await db.query("UPDATE web_sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL", [sessionId]);
}

/** Kullanıcının tüm oturumlarını (verilirse biri hariç) iptal eder. */
export async function revokeUserWebSessions(db: Db, userId: string, exceptSessionId?: string): Promise<void> {
  await db.query(
    `UPDATE web_sessions SET revoked_at = now()
     WHERE user_id = $1 AND revoked_at IS NULL AND ($2::uuid IS NULL OR id <> $2::uuid)`,
    [userId, exceptSessionId ?? null],
  );
}
