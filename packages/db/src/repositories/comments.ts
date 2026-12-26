import type { AccessContext, Scope } from "@mindcore/core";
import type { Db } from "../pool.ts";
import { mapMemory, MEMORY_COLUMNS, VISIBLE, visibilityParams, type Memory } from "./memories.ts";

/** Kayıt paylaşımı ve yorumlar (docs/SHARING.md). Görünürlük yalnızca memories.ts VISIBLE'dan gelir. */

export interface MemoryComment {
  id: string;
  memoryId: string;
  author: { id: string; displayName: string };
  /** Yorumu isteği yapan kullanıcı mı yazdı? */
  mine: boolean;
  content: string;
  createdAt: Date;
}

const mapComment = (r: any, userId: string): MemoryComment => ({
  id: r.id,
  memoryId: r.memory_id,
  author: { id: r.author_user_id, displayName: r.display_name },
  mine: r.author_user_id === userId,
  content: r.content,
  createdAt: r.created_at,
});

/** Kullanıcının sahip olduğu, silinmemiş kaydın organizasyonu; sahibi değilse null. */
export async function getOwnedMemoryOrg(db: Db, ownerUserId: string, id: string): Promise<string | null> {
  const { rows } = await db.query(
    "SELECT org_id FROM memories WHERE id = $1 AND owner_user_id = $2 AND deleted_at IS NULL",
    [id, ownerUserId],
  );
  return rows[0]?.org_id ?? null;
}

/** Kapsamı değiştirir. Koşul (sahip, silinmemiş) güncellemenin içindedir; sağlanmazsa null. */
export async function updateMemorySharing(
  db: Db,
  ownerUserId: string,
  id: string,
  sharing: { scope: Scope; teamId: string | null },
): Promise<Memory | null> {
  const { rows } = await db.query(
    `UPDATE memories m SET scope = $3, team_id = $4
      WHERE m.id = $1 AND m.owner_user_id = $2 AND m.deleted_at IS NULL
      RETURNING ${MEMORY_COLUMNS}`,
    [id, ownerUserId, sharing.scope, sharing.teamId],
  );
  return rows[0] ? mapMemory(rows[0]) : null;
}

/** Görünür kaydın yorumları, eskiden yeniye. Kayıt görünmüyorsa liste boştur. */
export async function listMemoryComments(db: Db, ctx: AccessContext, memoryId: string): Promise<MemoryComment[]> {
  const { rows } = await db.query(
    `SELECT c.id, c.memory_id, c.author_user_id, c.content, c.created_at, u.display_name
       FROM memory_comments c
       JOIN memories m ON m.id = c.memory_id
       JOIN users u ON u.id = c.author_user_id
      WHERE c.memory_id = $4 AND c.deleted_at IS NULL AND ${VISIBLE}
      ORDER BY c.created_at, c.id`,
    [...visibilityParams(ctx), memoryId],
  );
  return rows.map((r) => mapComment(r, ctx.userId));
}

/** Görünürlük denetimi ve yazma tek ifadededir; kayıt görünmüyorsa null. */
export async function insertMemoryComment(
  db: Db,
  ctx: AccessContext,
  memoryId: string,
  content: string,
): Promise<MemoryComment | null> {
  const { rows } = await db.query(
    `WITH c AS (
       INSERT INTO memory_comments(memory_id, author_user_id, content)
       SELECT m.id, $1::uuid, $5::text FROM memories m WHERE m.id = $4 AND ${VISIBLE}
       RETURNING id, memory_id, author_user_id, content, created_at)
     SELECT c.*, u.display_name FROM c JOIN users u ON u.id = c.author_user_id`,
    [...visibilityParams(ctx), memoryId, content],
  );
  return rows[0] ? mapComment(rows[0], ctx.userId) : null;
}

/** Yumuşak silme: kaydı görebilen yorum yazarı ya da kaydın sahibi. */
export async function softDeleteMemoryComment(
  db: Db,
  ctx: AccessContext,
  memoryId: string,
  commentId: string,
): Promise<boolean> {
  const { rowCount } = await db.query(
    `UPDATE memory_comments c SET deleted_at = now()
       FROM memories m
      WHERE c.id = $5 AND c.memory_id = $4 AND c.deleted_at IS NULL
        AND m.id = c.memory_id AND ${VISIBLE}
        AND (c.author_user_id = $1 OR m.owner_user_id = $1)`,
    [...visibilityParams(ctx), memoryId, commentId],
  );
  return (rowCount ?? 0) > 0;
}
