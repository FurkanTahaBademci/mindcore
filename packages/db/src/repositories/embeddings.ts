import type { AccessContext, MemoryKind } from "@mindcore/core";
import type { Db } from "../pool.ts";
import { VISIBLE, visibilityParams } from "./memories.ts";

export interface PendingEmbedding {
  id: string;
  title: string | null;
  content: string;
  filePath: string | null;
}

const toVector = (v: number[]) => `[${v.join(",")}]`;

/**
 * Bu model için henüz işlenmemiş kayıtlar. Başarısız olanlar üstel geri çekilmeyle
 * (1, 2, 4… dakika) en fazla maxAttempts kez yeniden denenir.
 */
export async function findPendingEmbeddings(
  db: Db,
  model: string,
  limit: number,
  maxAttempts: number,
): Promise<PendingEmbedding[]> {
  const { rows } = await db.query(
    `SELECT m.id, m.title, m.content, m.file_path
       FROM memories m
       LEFT JOIN embedding_state s ON s.memory_id = m.id AND s.model = $1
      WHERE m.deleted_at IS NULL
        AND (s.memory_id IS NULL
             OR (s.error IS NOT NULL AND s.attempts < $3
                 AND s.updated_at < now() - make_interval(mins => power(2, s.attempts - 1)::int)))
      ORDER BY m.created_at
      LIMIT $2`,
    [model, limit, maxAttempts],
  );
  return rows.map((r) => ({ id: r.id, title: r.title, content: r.content, filePath: r.file_path }));
}

/** Kaydın parça vektörlerini (eskileri silerek) yazar ve durumu "tamam" yapar. */
export async function saveEmbeddings(db: Db, memoryId: string, model: string, vectors: number[][]): Promise<void> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("DELETE FROM memory_embeddings WHERE memory_id = $1 AND model = $2", [memoryId, model]);
    if (vectors.length > 0) {
      await client.query(
        `INSERT INTO memory_embeddings(memory_id, model, chunk_index, embedding)
         SELECT $1, $2, i - 1, v::vector FROM unnest($3::text[]) WITH ORDINALITY AS t(v, i)`,
        [memoryId, model, vectors.map(toVector)],
      );
    }
    await client.query(
      `INSERT INTO embedding_state(memory_id, model, chunks, attempts, error, updated_at)
       VALUES ($1, $2, $3, 1, NULL, now())
       ON CONFLICT (memory_id, model) DO UPDATE
         SET chunks = EXCLUDED.chunks, attempts = embedding_state.attempts + 1, error = NULL, updated_at = now()`,
      [memoryId, model, vectors.length],
    );
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export async function markEmbeddingFailed(db: Db, memoryId: string, model: string, error: string): Promise<void> {
  await db.query(
    `INSERT INTO embedding_state(memory_id, model, attempts, error, updated_at)
     VALUES ($1, $2, 1, $3, now())
     ON CONFLICT (memory_id, model) DO UPDATE
       SET attempts = embedding_state.attempts + 1, error = EXCLUDED.error, updated_at = now()`,
    [memoryId, model, error.slice(0, 1000)],
  );
}

export interface VectorSearchOptions {
  embedding: number[];
  model: string;
  minSimilarity: number;
  orgId?: string;
  projectId?: string;
  kinds?: MemoryKind[];
  limit: number;
}

/**
 * Kosinüs benzerliğiyle arama; bir kaydın skoru en benzer parçasının skorudur ve o parçanın
 * sırası (chunkIndex) da döner: paketleyici uzun kayıtlarda alıntıyı bu parçadan alır.
 * Görünürlük filtresi aynı sorguda uygulanır (kiracılar arası sızıntı olmaz).
 * Şimdilik tam tarama: Faz 3'te HNSW indeksi + iterative scan.
 */
export async function vectorSearch(
  db: Db,
  ctx: AccessContext,
  opts: VectorSearchOptions,
): Promise<Array<{ id: string; similarity: number; chunkIndex: number }>> {
  const { rows } = await db.query(
    `SELECT id, chunk_index, similarity FROM (
       SELECT DISTINCT ON (e.memory_id) e.memory_id AS id, e.chunk_index,
              1 - (e.embedding <=> $4::vector) AS similarity
         FROM memory_embeddings e
         JOIN memories m ON m.id = e.memory_id
        WHERE e.model = $5 AND ${VISIBLE}
          AND ($6::uuid IS NULL OR m.project_id = $6)
          AND ($7::text[] IS NULL OR m.kind = ANY($7))
        ORDER BY e.memory_id, e.embedding <=> $4::vector
     ) best
     WHERE similarity >= $8
     ORDER BY similarity DESC
     LIMIT $9`,
    [
      ...visibilityParams(ctx, opts.orgId),
      toVector(opts.embedding),
      opts.model,
      opts.projectId ?? null,
      opts.kinds ?? null,
      opts.minSimilarity,
      opts.limit,
    ],
  );
  return rows.map((r) => ({ id: r.id, similarity: Number(r.similarity), chunkIndex: Number(r.chunk_index) }));
}

/** Kullanıcının kendi kayıtları için işleme durumu. */
export async function embeddingStatus(db: Db, userId: string, model: string) {
  const { rows } = await db.query(
    `SELECT count(*) FILTER (WHERE s.memory_id IS NOT NULL AND s.error IS NULL)::int AS done,
            count(*) FILTER (WHERE s.error IS NOT NULL)::int AS failed,
            count(*) FILTER (WHERE s.memory_id IS NULL)::int AS pending
       FROM memories m
       LEFT JOIN embedding_state s ON s.memory_id = m.id AND s.model = $2
      WHERE m.owner_user_id = $1 AND m.deleted_at IS NULL`,
    [userId, model],
  );
  return rows[0] as { done: number; failed: number; pending: number };
}
