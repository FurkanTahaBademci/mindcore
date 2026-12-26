import type { OrgRole, TeamRole } from "@mindcore/core";
import type { Db } from "../pool.ts";

export interface Org {
  id: string;
  name: string;
  slug: string;
  role?: OrgRole;
}

export interface Team {
  id: string;
  orgId: string;
  name: string;
}

/** Org oluşturur ve oluşturanı 'owner' yapar (tek transaction). */
export async function createOrg(db: Db, ownerId: string, name: string, slug: string): Promise<Org> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      "INSERT INTO organizations(name, slug) VALUES ($1, $2) RETURNING id, name, slug",
      [name, slug],
    );
    await client.query("INSERT INTO org_members(org_id, user_id, role) VALUES ($1, $2, 'owner')", [
      rows[0].id,
      ownerId,
    ]);
    await client.query("COMMIT");
    return { ...rows[0], role: "owner" };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function findOrgBySlug(db: Db, slug: string): Promise<Org | null> {
  const { rows } = await db.query("SELECT id, name, slug FROM organizations WHERE slug = $1", [slug]);
  return rows[0] ?? null;
}

export async function getOrg(db: Db, id: string): Promise<Org | null> {
  const { rows } = await db.query("SELECT id, name, slug FROM organizations WHERE id = $1", [id]);
  return rows[0] ?? null;
}

export async function listOrgsForUser(db: Db, userId: string): Promise<Org[]> {
  const { rows } = await db.query(
    `SELECT o.id, o.name, o.slug, m.role FROM organizations o
       JOIN org_members m ON m.org_id = o.id WHERE m.user_id = $1 ORDER BY o.name`,
    [userId],
  );
  return rows;
}

/** Yalnızca yeni üye ekler; zaten üyeyse rolüne DOKUNMAZ ve false döner (son sahip böyle düşürülemez). */
export async function addOrgMember(db: Db, orgId: string, userId: string, role: OrgRole): Promise<boolean> {
  const { rowCount } = await db.query(
    "INSERT INTO org_members(org_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT (org_id, user_id) DO NOTHING",
    [orgId, userId, role],
  );
  return (rowCount ?? 0) > 0;
}

/** Rolü koşulsuz yazar; yetki ve son sahip denetimi yapmaz (rol değişikliği: org-admin.ts withLockedOrgMembers). */
export async function upsertOrgMember(db: Db, orgId: string, userId: string, role: OrgRole) {
  await db.query(
    `INSERT INTO org_members(org_id, user_id, role) VALUES ($1, $2, $3)
     ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
    [orgId, userId, role],
  );
}

export async function listOrgMembers(db: Db, orgId: string) {
  const { rows } = await db.query(
    `SELECT u.id, u.email, u.display_name, u.status, m.role FROM org_members m
       JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 ORDER BY u.display_name`,
    [orgId],
  );
  return rows.map((r) => ({ id: r.id, email: r.email, displayName: r.display_name, status: r.status, role: r.role }));
}

export async function createTeam(db: Db, orgId: string, name: string, creatorId: string): Promise<Team> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query(
      "INSERT INTO teams(org_id, name) VALUES ($1, $2) RETURNING id, org_id, name",
      [orgId, name],
    );
    await client.query(
      "INSERT INTO team_members(team_id, user_id, role) VALUES ($1, $2, 'maintainer')",
      [rows[0].id, creatorId],
    );
    await client.query("COMMIT");
    return { id: rows[0].id, orgId: rows[0].org_id, name: rows[0].name };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function getTeam(db: Db, teamId: string): Promise<Team | null> {
  const { rows } = await db.query("SELECT id, org_id, name FROM teams WHERE id = $1", [teamId]);
  return rows[0] ? { id: rows[0].id, orgId: rows[0].org_id, name: rows[0].name } : null;
}

export async function listTeams(db: Db, orgId: string): Promise<Team[]> {
  const { rows } = await db.query("SELECT id, org_id, name FROM teams WHERE org_id = $1 ORDER BY name", [
    orgId,
  ]);
  return rows.map((r) => ({ id: r.id, orgId: r.org_id, name: r.name }));
}

export async function upsertTeamMember(db: Db, teamId: string, userId: string, role: TeamRole) {
  await db.query(
    `INSERT INTO team_members(team_id, user_id, role) VALUES ($1, $2, $3)
     ON CONFLICT (team_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
    [teamId, userId, role],
  );
}

export async function isOrgMember(db: Db, orgId: string, userId: string): Promise<boolean> {
  const { rowCount } = await db.query("SELECT 1 FROM org_members WHERE org_id = $1 AND user_id = $2", [
    orgId,
    userId,
  ]);
  return (rowCount ?? 0) > 0;
}

/**
 * Kullanıcının kişisel org'u: sahibi olduğu ve slug'ı kişisel org kuralıyla (`<e-posta>-<id ilk 6>`,
 * bkz. identity/service.ts createPersonalOrg) biten org; yoksa sahibi olduğu en eski org.
 */
export async function findPersonalOrgId(db: Db, userId: string): Promise<string | null> {
  const { rows } = await db.query(
    `SELECT o.id FROM organizations o JOIN org_members m ON m.org_id = o.id
     WHERE m.user_id = $1 AND m.role = 'owner'
     ORDER BY (o.slug LIKE '%-' || left($1::text, 6)) DESC, o.created_at, o.id
     LIMIT 1`,
    [userId],
  );
  return rows[0]?.id ?? null;
}
