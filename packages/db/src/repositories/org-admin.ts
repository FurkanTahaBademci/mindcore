import type { OrgRole, TeamMember } from "@mindcore/core";
import type pg from "pg";
import type { Db } from "../pool.ts";
import type { Org, Team } from "./orgs.ts";

type Tx = pg.PoolClient;

/** fn hata atarsa her şey geri alınır. İçeride yalnızca verilen istemci kullanılmalı (havuz 1 olabilir). */
export async function inTransaction<T>(db: Db, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export interface LockedOrgMembers {
  /** Kilit alındıktan sonraki güncel roller (userId -> rol). */
  roles: ReadonlyMap<string, OrgRole>;
  setRole(userId: string, role: OrgRole): Promise<void>;
  /** Üyeliği ve bu organizasyonun ekiplerindeki üyelikleri birlikte siler. */
  remove(userId: string): Promise<void>;
}

/**
 * Organizasyonun üyelik satırlarını kilitleyip fn'i aynı transaction'da çalıştırır.
 * "Son sahip" kuralı güncel rollerle değerlendirilsin diye tüm satırlar kilitlenir: iki sahip
 * aynı anda ayrılırsa ikincisi bekler ve kendisini tek sahip olarak görür.
 */
export function withLockedOrgMembers<T>(
  db: Db,
  orgId: string,
  fn: (members: LockedOrgMembers) => Promise<T>,
): Promise<T> {
  return inTransaction(db, async (tx) => {
    // Sabit sıra: eşzamanlı iki istek satırları ters sırada kilitleyip birbirini beklemesin.
    const { rows } = await tx.query(
      "SELECT user_id, role FROM org_members WHERE org_id = $1 ORDER BY user_id FOR UPDATE",
      [orgId],
    );
    return fn({
      roles: new Map(rows.map((r): [string, OrgRole] => [r.user_id, r.role])),
      async setRole(userId, role) {
        await tx.query("UPDATE org_members SET role = $3 WHERE org_id = $1 AND user_id = $2", [orgId, userId, role]);
      },
      async remove(userId) {
        await tx.query(
          "DELETE FROM team_members WHERE user_id = $2 AND team_id IN (SELECT id FROM teams WHERE org_id = $1)",
          [orgId, userId],
        );
        await tx.query("DELETE FROM org_members WHERE org_id = $1 AND user_id = $2", [orgId, userId]);
      },
    });
  });
}

export async function renameOrg(db: Db, orgId: string, name: string): Promise<Org | null> {
  const { rows } = await db.query("UPDATE organizations SET name = $2 WHERE id = $1 RETURNING id, name, slug", [
    orgId,
    name,
  ]);
  return rows[0] ?? null;
}

/** Ad organizasyonda benzersizdir; çakışma 23505 atar. */
export function renameTeam(db: Db, teamId: string, name: string): Promise<Team | null> {
  // Tek sorgu ama transaction içinde: PGlite soketi (db:lite, testler) transaction dışındaki
  // kısıt hatasından sonra bağlantıyı koparıyor ve bir sonraki istek 500 alıyor.
  return inTransaction(db, async (tx) => {
    const { rows } = await tx.query("UPDATE teams SET name = $2 WHERE id = $1 RETURNING id, org_id, name", [
      teamId,
      name,
    ]);
    return rows[0] ? { id: rows[0].id, orgId: rows[0].org_id, name: rows[0].name } : null;
  });
}

export async function listTeamMembers(db: Db, teamId: string): Promise<TeamMember[]> {
  // org_members birleşimi: organizasyondan ayrılmış birinin artık satırı kalsa bile listede görünmez.
  const { rows } = await db.query(
    `SELECT u.id, u.email, u.display_name, u.status, tm.role
       FROM team_members tm
       JOIN teams t ON t.id = tm.team_id
       JOIN org_members om ON om.org_id = t.org_id AND om.user_id = tm.user_id
       JOIN users u ON u.id = tm.user_id
      WHERE tm.team_id = $1 ORDER BY u.display_name, u.id`,
    [teamId],
  );
  return rows.map((r) => ({ id: r.id, email: r.email, displayName: r.display_name, status: r.status, role: r.role }));
}

export async function removeTeamMember(db: Db, teamId: string, userId: string): Promise<boolean> {
  const { rowCount } = await db.query("DELETE FROM team_members WHERE team_id = $1 AND user_id = $2", [
    teamId,
    userId,
  ]);
  return (rowCount ?? 0) > 0;
}

/**
 * Ekibi siler. memories.team_id ON DELETE CASCADE olduğu için kayıtlar önce sahibine 'personal'
 * olarak devredilir (yumuşak silinmişler dahil); hiçbir kayıt kaybolmaz.
 */
export function deleteTeamKeepingMemories(db: Db, teamId: string): Promise<boolean> {
  return inTransaction(db, async (tx) => {
    // Önce ekip satırı kilitlenir: araya giren yeni bir ekip kaydı (FK) bekler, CASCADE ile silinmez.
    const { rowCount } = await tx.query("SELECT 1 FROM teams WHERE id = $1 FOR UPDATE", [teamId]);
    if (!rowCount) return false;
    await tx.query(
      `UPDATE memories
          SET scope = CASE WHEN scope = 'team' THEN 'personal' ELSE scope END, team_id = NULL
        WHERE team_id = $1`,
      [teamId],
    );
    await tx.query("DELETE FROM teams WHERE id = $1", [teamId]);
    return true;
  });
}
