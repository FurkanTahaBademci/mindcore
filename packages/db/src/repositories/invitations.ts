import type { Db } from "../pool.ts";

export type InvitationKind = "invite" | "reset";

export interface Invitation {
  id: string;
  email: string;
  kind: InvitationKind;
  userId: string;
  orgId: string | null;
  createdAt: Date;
  expiresAt: Date;
}

const mapInvitation = (r: any): Invitation => ({
  id: r.id,
  email: r.email,
  kind: r.kind,
  userId: r.user_id,
  orgId: r.org_id,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
});

const PENDING = "used_at IS NULL AND revoked_at IS NULL AND expires_at > now()";
const PENDING_I = "i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()";

export async function createInvitation(
  db: Db,
  input: {
    tokenHash: string;
    email: string;
    kind: InvitationKind;
    userId: string;
    orgId?: string | null;
    invitedBy?: string | null;
    ttlMs: number;
  },
): Promise<Invitation> {
  const { rows } = await db.query(
    `INSERT INTO invitations(token_hash, email, kind, user_id, org_id, invited_by, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7))
     RETURNING *`,
    [input.tokenHash, input.email, input.kind, input.userId, input.orgId ?? null, input.invitedBy ?? null, input.ttlMs / 1000],
  );
  return mapInvitation(rows[0]);
}

/** Kullanıcının bekleyen bağlantılarını iptal eder (yenisi verilmeden önce). */
export async function revokePendingInvitations(db: Db, userId: string): Promise<void> {
  await db.query(
    "UPDATE invitations SET revoked_at = now() WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL",
    [userId],
  );
}

/** Kullanılmamış, iptal edilmemiş ve süresi dolmamış bağlantıyı bulur. */
export async function findPendingInvitation(
  db: Db,
  tokenHash: string,
): Promise<(Invitation & { displayName: string; userStatus: string }) | null> {
  const { rows } = await db.query(
    `SELECT i.*, u.display_name, u.status AS user_status
     FROM invitations i JOIN users u ON u.id = i.user_id
     WHERE i.token_hash = $1 AND ${PENDING_I}`,
    [tokenHash],
  );
  const r = rows[0];
  return r ? { ...mapInvitation(r), displayName: r.display_name, userStatus: r.user_status } : null;
}

/** Bağlantıyı tek seferlik olarak tüketir; yarışta yalnızca bir istek başarılı olur. */
export async function consumeInvitation(db: Db, id: string): Promise<boolean> {
  const { rowCount } = await db.query(`UPDATE invitations SET used_at = now() WHERE id = $1 AND ${PENDING}`, [id]);
  return (rowCount ?? 0) > 0;
}

export async function listPendingInvitations(db: Db) {
  const { rows } = await db.query(
    `SELECT i.*, b.id AS by_id, b.display_name AS by_name
     FROM invitations i LEFT JOIN users b ON b.id = i.invited_by
     WHERE ${PENDING_I}
     ORDER BY i.created_at DESC`,
  );
  return rows.map((r) => {
    const inv = mapInvitation(r);
    return {
      id: inv.id,
      email: inv.email,
      kind: inv.kind,
      createdAt: inv.createdAt,
      expiresAt: inv.expiresAt,
      invitedBy: r.by_id ? { id: r.by_id as string, displayName: r.by_name as string } : null,
    };
  });
}

export async function revokeInvitation(db: Db, id: string): Promise<boolean> {
  const { rowCount } = await db.query(
    "UPDATE invitations SET revoked_at = now() WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL",
    [id],
  );
  return (rowCount ?? 0) > 0;
}
