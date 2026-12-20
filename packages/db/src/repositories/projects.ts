import type { Db } from "../pool.ts";

export interface Project {
  id: string;
  orgId: string;
  teamId: string | null;
  name: string;
  slug: string;
  repoUrl: string | null;
  createdAt: Date;
}

const map = (r: any): Project => ({
  id: r.id,
  orgId: r.org_id,
  teamId: r.team_id,
  name: r.name,
  slug: r.slug,
  repoUrl: r.repo_url,
  createdAt: r.created_at,
});

export async function createProject(
  db: Db,
  input: { orgId: string; teamId?: string; name: string; slug: string; repoUrl?: string; createdBy: string },
): Promise<Project> {
  const { rows } = await db.query(
    `INSERT INTO projects(org_id, team_id, name, slug, repo_url, created_by)
     VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
    [input.orgId, input.teamId ?? null, input.name, input.slug, input.repoUrl ?? null, input.createdBy],
  );
  return map(rows[0]);
}

export async function getProject(db: Db, id: string): Promise<Project | null> {
  const { rows } = await db.query("SELECT * FROM projects WHERE id = $1", [id]);
  return rows[0] ? map(rows[0]) : null;
}

export async function findProjectBySlug(db: Db, orgId: string, slug: string): Promise<Project | null> {
  const { rows } = await db.query("SELECT * FROM projects WHERE org_id = $1 AND slug = $2", [orgId, slug]);
  return rows[0] ? map(rows[0]) : null;
}

export async function listProjects(db: Db, orgIds: string[]): Promise<Project[]> {
  const { rows } = await db.query(
    "SELECT * FROM projects WHERE org_id = ANY($1::uuid[]) ORDER BY created_at DESC",
    [orgIds],
  );
  return rows.map(map);
}
