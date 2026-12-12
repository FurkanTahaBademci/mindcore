import type { Db } from "../pool.ts";

export interface RetrievalLog {
  userId: string;
  orgId: string | null;
  projectId: string | null;
  channel: "api" | "mcp";
  mode: string;
  query: string;
  tokenBudget: number;
  candidateCount: number;
  candidateTokens: number;
  returnedCount: number;
  returnedTokens: number;
  projectTokens: number | null;
  latencyMs: number;
}

export async function insertRetrievalLog(db: Db, l: RetrievalLog): Promise<void> {
  await db.query(
    `INSERT INTO retrieval_logs(user_id, org_id, project_id, channel, query, token_budget,
       candidate_count, candidate_tokens, returned_count, returned_tokens, project_tokens, latency_ms, mode)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [
      l.userId, l.orgId, l.projectId, l.channel, l.query, l.tokenBudget,
      l.candidateCount, l.candidateTokens, l.returnedCount, l.returnedTokens, l.projectTokens, l.latencyMs, l.mode,
    ],
  );
}

/** Kullanıcının bağlam isteklerinin özet istatistiği. */
export async function retrievalStats(db: Db, userId: string) {
  const { rows } = await db.query(
    `SELECT count(*)::int AS requests,
            COALESCE(sum(returned_tokens), 0)::int AS returned_tokens,
            COALESCE(sum(project_tokens), 0)::int AS baseline_tokens,
            COALESCE(avg(latency_ms), 0)::int AS avg_latency_ms
       FROM retrieval_logs WHERE user_id = $1`,
    [userId],
  );
  return rows[0] as { requests: number; returned_tokens: number; baseline_tokens: number; avg_latency_ms: number };
}
