import type { TaskPriority, TaskStatus, TaskStatusFilter } from "@mindcore/core";
import type { Db } from "../pool.ts";

export interface ProjectTask {
  id: string;
  orgId: string;
  projectId: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  assigneeUserId: string | null;
  assigneeName: string | null;
  /** Atanan kişi hâlâ organizasyonun üyesi mi (atanan yoksa false). */
  assigneeIsMember: boolean;
  claimedByTool: string | null;
  statusNote: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

const map = (r: any): ProjectTask => ({
  id: r.id,
  orgId: r.org_id,
  projectId: r.project_id,
  title: r.title,
  description: r.description,
  status: r.status,
  priority: r.priority,
  assigneeUserId: r.assignee_user_id,
  assigneeName: r.assignee_name,
  assigneeIsMember: r.assignee_is_member,
  claimedByTool: r.claimed_by_tool,
  statusNote: r.status_note,
  createdBy: r.created_by,
  createdByName: r.created_by_name,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
  completedAt: r.completed_at,
});

/** `source` tablo ya da yazan bir CTE'dir; kişi adları tek sorguda eklenir. */
const selectFrom = (source: string) => `
  SELECT t.*, a.display_name AS assignee_name, c.display_name AS created_by_name,
         EXISTS (SELECT 1 FROM org_members m
                 WHERE m.org_id = t.org_id AND m.user_id = t.assignee_user_id) AS assignee_is_member
  FROM ${source} t
  LEFT JOIN users a ON a.id = t.assignee_user_id
  LEFT JOIN users c ON c.id = t.created_by`;

export async function createTask(
  db: Db,
  input: {
    orgId: string;
    projectId: string;
    title: string;
    description: string | null;
    priority: TaskPriority;
    assigneeUserId: string | null;
    createdBy: string;
  },
): Promise<ProjectTask> {
  const { rows } = await db.query(
    `WITH t AS (
       INSERT INTO project_tasks(org_id, project_id, title, description, priority, assignee_user_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *
     ) ${selectFrom("t")}`,
    [
      input.orgId,
      input.projectId,
      input.title,
      input.description,
      input.priority,
      input.assigneeUserId,
      input.createdBy,
    ],
  );
  return map(rows[0]);
}

export async function getTask(db: Db, id: string): Promise<ProjectTask | null> {
  const { rows } = await db.query(`${selectFrom("project_tasks")} WHERE t.id = $1`, [id]);
  return rows[0] ? map(rows[0]) : null;
}

/** Açık görevler önce (öncelik, sonra eskiden yeniye), tamamlananlar sonda (yeniden eskiye). */
export async function listTasks(
  db: Db,
  projectId: string,
  filter: { status?: TaskStatusFilter; assigneeUserId?: string | null; limit: number },
): Promise<ProjectTask[]> {
  const params: unknown[] = [projectId];
  const where = ["t.project_id = $1"];
  if (filter.status === "open") where.push("t.status <> 'done'");
  else if (filter.status) where.push(`t.status = $${params.push(filter.status)}`);
  if (filter.assigneeUserId === null) where.push("t.assignee_user_id IS NULL");
  else if (filter.assigneeUserId) where.push(`t.assignee_user_id = $${params.push(filter.assigneeUserId)}`);
  const { rows } = await db.query(
    `${selectFrom("project_tasks")}
     WHERE ${where.join(" AND ")}
     ORDER BY t.status = 'done', t.completed_at DESC NULLS LAST,
              CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END, t.created_at, t.id
     LIMIT $${params.push(filter.limit)}`,
    params,
  );
  return rows.map(map);
}

export interface TaskPatch {
  title?: string;
  description?: string | null;
  status?: TaskStatus;
  priority?: TaskPriority;
  statusNote?: string | null;
  assigneeUserId?: string | null;
  claimedByTool?: string | null;
}

const PATCH_COLUMNS: Record<keyof TaskPatch, string> = {
  title: "title",
  description: "description",
  status: "status",
  priority: "priority",
  statusNote: "status_note",
  assigneeUserId: "assignee_user_id",
  claimedByTool: "claimed_by_tool",
};

/**
 * Verilen alanları yazar; completed_at durumu izler. `expectedAssignee` verilirse satır yalnızca
 * atanan kişi hâlâ oysa değişir (arada başkası üstlendiyse null döner).
 */
export async function updateTask(
  db: Db,
  id: string,
  patch: TaskPatch,
  expectedAssignee?: { userId: string | null },
): Promise<ProjectTask | null> {
  const params: unknown[] = [id];
  const sets = ["updated_at = now()"];
  for (const key of Object.keys(PATCH_COLUMNS) as Array<keyof TaskPatch>) {
    if (patch[key] !== undefined) sets.push(`${PATCH_COLUMNS[key]} = $${params.push(patch[key])}`);
  }
  if (patch.status === "done") sets.push("completed_at = COALESCE(completed_at, now())");
  else if (patch.status) sets.push("completed_at = NULL");
  const guard = expectedAssignee
    ? ` AND assignee_user_id IS NOT DISTINCT FROM $${params.push(expectedAssignee.userId)}::uuid`
    : "";
  const { rows } = await db.query(
    `WITH t AS (UPDATE project_tasks SET ${sets.join(", ")} WHERE id = $1${guard} RETURNING *) ${selectFrom("t")}`,
    params,
  );
  return rows[0] ? map(rows[0]) : null;
}

/**
 * Görevi atomik olarak üstlenir (tek koşullu UPDATE); koşul tutmazsa null döner.
 * Tutar: görev bitmemişse ve (sahipsizse | zaten benimse | atanan kişi artık org üyesi değilse).
 * Benim olan ve sürmekte olan görev başka bir araçtaysa yalnızca `force` ile devralınır.
 */
export async function claimTask(
  db: Db,
  input: { id: string; userId: string; tool: string | null; force: boolean },
): Promise<ProjectTask | null> {
  const { rows } = await db.query(
    `WITH t AS (
       UPDATE project_tasks p
       SET assignee_user_id = $2, claimed_by_tool = $3, status = 'in_progress', updated_at = now()
       WHERE p.id = $1 AND p.status <> 'done' AND (
         p.assignee_user_id IS NULL
         OR (p.assignee_user_id = $2 AND (
              $4::boolean OR p.status <> 'in_progress' OR p.claimed_by_tool IS NULL OR p.claimed_by_tool = $3::text))
         OR NOT EXISTS (SELECT 1 FROM org_members m
                        WHERE m.org_id = p.org_id AND m.user_id = p.assignee_user_id)
       )
       RETURNING *
     ) ${selectFrom("t")}`,
    [input.id, input.userId, input.tool, input.force],
  );
  return rows[0] ? map(rows[0]) : null;
}

/** Görevi bırakır (yapılacak durumuna döner). `asManager` değilse yalnızca atanan kişi bırakabilir. */
export async function releaseTask(
  db: Db,
  input: { id: string; userId: string; asManager: boolean },
): Promise<ProjectTask | null> {
  const { rows } = await db.query(
    `WITH t AS (
       UPDATE project_tasks
       SET assignee_user_id = NULL, claimed_by_tool = NULL, status = 'todo', updated_at = now()
       WHERE id = $1 AND status <> 'done' AND assignee_user_id IS NOT NULL
         AND ($3::boolean OR assignee_user_id = $2)
       RETURNING *
     ) ${selectFrom("t")}`,
    [input.id, input.userId, input.asManager],
  );
  return rows[0] ? map(rows[0]) : null;
}

export async function deleteTask(db: Db, id: string): Promise<void> {
  await db.query("DELETE FROM project_tasks WHERE id = $1", [id]);
}
