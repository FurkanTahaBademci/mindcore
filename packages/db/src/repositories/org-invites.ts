import type { MyOrgInvite, OrgInvite, OrgRole } from "@mindcore/core";
import type { Db } from "../pool.ts";
import { inTransaction } from "./org-admin.ts";

/** Bekleyen davet zaten varsa DOKUNMAZ ve null döner. */
export async function createOrgInvite(
  db: Db,
  input: { orgId: string; userId: string; role: OrgRole; invitedBy: string },
): Promise<string | null> {
  const { rows } = await db.query(
    `INSERT INTO org_invites(org_id, user_id, role, invited_by) VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id, user_id) DO NOTHING RETURNING id`,
    [input.orgId, input.userId, input.role, input.invitedBy],
  );
  return rows[0]?.id ?? null;
}

/** Organizasyonun bekleyen davetleri (yönetici görünümü). */
export async function listOrgInvites(db: Db, orgId: string): Promise<OrgInvite[]> {
  const { rows } = await db.query(
    `SELECT i.id, i.role, i.created_at, u.email, b.display_name AS invited_by
       FROM org_invites i JOIN users u ON u.id = i.user_id JOIN users b ON b.id = i.invited_by
      WHERE i.org_id = $1 ORDER BY i.created_at DESC, i.id`,
    [orgId],
  );
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    role: r.role,
    invitedBy: r.invited_by,
    createdAt: r.created_at.toISOString(),
  }));
}

/** Kullanıcının kendisine gelen, yanıt bekleyen davetler. */
export async function listInvitesForUser(db: Db, userId: string): Promise<MyOrgInvite[]> {
  const { rows } = await db.query(
    `SELECT i.id, i.role, i.created_at, o.name AS org_name, b.display_name, b.email
       FROM org_invites i JOIN organizations o ON o.id = i.org_id JOIN users b ON b.id = i.invited_by
      WHERE i.user_id = $1 ORDER BY i.created_at DESC, i.id`,
    [userId],
  );
  return rows.map((r) => ({
    id: r.id,
    orgName: r.org_name,
    role: r.role,
    invitedBy: { displayName: r.display_name, email: r.email },
    createdAt: r.created_at.toISOString(),
  }));
}

export async function cancelOrgInvite(db: Db, orgId: string, inviteId: string): Promise<boolean> {
  const { rowCount } = await db.query("DELETE FROM org_invites WHERE id = $1 AND org_id = $2", [inviteId, orgId]);
  return (rowCount ?? 0) > 0;
}

export async function declineOrgInvite(db: Db, userId: string, inviteId: string): Promise<boolean> {
  const { rowCount } = await db.query("DELETE FROM org_invites WHERE id = $1 AND user_id = $2", [inviteId, userId]);
  return (rowCount ?? 0) > 0;
}

/**
 * Daveti tüketip üyeliği açar (tek transaction). Davet eden artık bu rolü veremiyorsa (yetkisi
 * alınmış, ayrılmış ya da askıda) üyelik açılmaz, geçersiz davet silinir ve "invalid" döner.
 */
export function acceptOrgInvite(
  db: Db,
  userId: string,
  inviteId: string,
): Promise<{ orgId: string; role: OrgRole } | "invalid" | null> {
  return inTransaction(db, async (tx) => {
    const { rows } = await tx.query(
      "DELETE FROM org_invites WHERE id = $1 AND user_id = $2 RETURNING org_id, role, invited_by",
      [inviteId, userId],
    );
    const invite = rows[0];
    if (!invite) return null;
    // Kilit: davet edenin rolü bu arada düşürülüyorsa sonucu beklenir.
    const inviter = await tx.query(
      `SELECT m.role FROM org_members m JOIN users u ON u.id = m.user_id
        WHERE m.org_id = $1 AND m.user_id = $2 AND u.status = 'active' FOR SHARE OF m`,
      [invite.org_id, invite.invited_by],
    );
    const by: OrgRole | undefined = inviter.rows[0]?.role;
    if (by !== "owner" && (by !== "admin" || invite.role === "owner")) return "invalid";
    await tx.query(
      "INSERT INTO org_members(org_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT (org_id, user_id) DO NOTHING",
      [invite.org_id, userId, invite.role],
    );
    const member = await tx.query("SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2", [
      invite.org_id,
      userId,
    ]);
    return { orgId: invite.org_id, role: member.rows[0].role };
  });
}
