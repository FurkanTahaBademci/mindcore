import { createHash } from "node:crypto";
import {
  fuseRankings,
  type SearchMode,
  assertCanWrite,
  assertOrgMember,
  BadRequest,
  estimateTokens,
  NotFound,
  packContext,
  redactSecrets,
  type AccessContext,
  type ContextInput,
  type IngestBatchInput,
  type SearchInput,
} from "@mindcore/core";
import * as repo from "@mindcore/db";
import type { Deps } from "../../deps.ts";
import { projectsService } from "../projects/service.ts";

export function memoryService(deps: Deps) {
  const { db, config } = deps;
  const projects = projectsService(deps);

  /** Arama filtresindeki org/proje erişimini doğrular; proje verildiyse org'u ondan türetir. */
  async function resolveScope(ctx: AccessContext, orgId?: string, projectId?: string) {
    if (orgId) assertOrgMember(ctx, orgId);
    if (!projectId) return { orgId, projectId };
    const project = await projects.getAccessible(ctx, projectId);
    if (orgId && project.orgId !== orgId) throw new BadRequest("Proje bu organizasyona ait değil");
    return { orgId: project.orgId, projectId };
  }

  /**
   * Hibrit arama: kelime (FTS) ve anlamsal (vektör) sıralamalarını RRF ile birleştirir.
   * Vektör sağlayıcısı yoksa veya hata verirse kelime aramasına düşer.
   */
  async function hybridSearch(ctx: AccessContext, input: SearchInput): Promise<{ hits: Hit[]; mode: SearchMode }> {
    const scope = await resolveScope(ctx, input.orgId, input.projectId);
    const filter = { ...scope, kinds: input.kinds };
    const pool = Math.max(input.limit * 2, 20);
    const embedder = deps.embedder;
    let mode: SearchMode = embedder ? input.mode : "keyword";

    const keywordP =
      mode === "semantic" ? Promise.resolve([]) : repo.searchMemories(db, ctx, { ...filter, query: input.query, limit: pool });
    const semanticP =
      mode === "keyword" || !embedder
        ? Promise.resolve([])
        : embedder
            .embed([input.query], "query")
            .then(([embedding]) =>
              repo.vectorSearch(db, ctx, {
                ...filter,
                embedding: embedding!,
                model: embedder.id,
                minSimilarity: embedder.minSimilarity,
                limit: pool,
              }),
            )
            .catch((err) => {
              deps.onSearchDegraded?.(err);
              mode = "keyword";
              return [];
            });
    const [keyword, semantic] = await Promise.all([keywordP, semanticP]);

    const similarity = new Map(semantic.map((h) => [h.id, h.similarity]));
    const fused = fuseRankings({ keyword: keyword.map((h) => h.id), semantic: semantic.map((h) => h.id) }).slice(
      0,
      input.limit,
    );
    const byId = new Map<string, repo.Memory>(keyword.map((h) => [h.id, h]));
    const missing = fused.filter((f) => !byId.has(f.id)).map((f) => f.id);
    for (const m of await repo.getVisibleMemories(db, ctx, missing)) byId.set(m.id, m);

    const hits = fused.flatMap((f) => {
      const memory = byId.get(f.id);
      return memory
        ? [{ ...memory, score: f.score, matchedBy: f.sources, similarity: similarity.get(f.id) ?? null }]
        : [];
    });
    return { hits, mode };
  }

  return {
    /** Eklentilerden gelen kayıtları: yetki kontrolü → gizli bilgi maskeleme → tekilleştirme → yazma. */
    async ingest(ctx: AccessContext, input: IngestBatchInput) {
      assertOrgMember(ctx, input.orgId);
      const project = input.projectId ? await projects.getAccessible(ctx, input.projectId) : null;
      if (project && project.orgId !== input.orgId) throw new BadRequest("Proje bu organizasyona ait değil");

      const sessionId = input.session
        ? await repo.upsertSession(db, {
            orgId: input.orgId,
            userId: ctx.userId,
            projectId: project?.id ?? null,
            platform: input.platform,
            externalId: input.session.externalId,
            title: input.session.title,
          })
        : null;

      let redactions = 0;
      const rows: repo.NewMemory[] = input.items.map((item) => {
        // Ekip kapsamında teamId verilmemişse projenin ekibi kullanılır.
        const teamId = item.scope === "team" ? (item.teamId ?? project?.teamId ?? undefined) : undefined;
        assertCanWrite(ctx, input.orgId, item.scope, teamId);
        const clean = redactSecrets(item.content);
        redactions += clean.redactions;
        return {
          orgId: input.orgId,
          ownerUserId: ctx.userId,
          projectId: project?.id ?? null,
          teamId: teamId ?? null,
          sessionId,
          scope: item.scope,
          kind: item.kind,
          sourcePlatform: input.platform,
          sourceRef: item.sourceRef ?? null,
          title: item.title ? redactSecrets(item.title).text : null,
          content: clean.text,
          contentHash: createHash("sha256").update(clean.text).digest("hex"),
          filePath: item.filePath ?? null,
          tags: item.tags,
          metadata: item.metadata,
          tokenCount: estimateTokens(clean.text),
          occurredAt: item.occurredAt ? new Date(item.occurredAt) : null,
        };
      });

      const result = await repo.insertMemories(db, rows);
      if (result.inserted.length > 0) deps.onMemoriesAdded?.();
      return { sessionId, inserted: result.inserted.length, skipped: result.skipped, redactions, ids: result.inserted };
    },

    async search(ctx: AccessContext, input: SearchInput) {
      const { hits } = await hybridSearch(ctx, input);
      return hits.map((h) => ({
        id: h.id,
        kind: h.kind,
        scope: h.scope,
        title: h.title,
        filePath: h.filePath,
        projectId: h.projectId,
        platform: h.sourcePlatform,
        occurredAt: h.occurredAt,
        tokenCount: h.tokenCount,
        score: h.score,
        matchedBy: h.matchedBy,
        similarity: h.similarity,
        snippet: h.content.slice(0, 280),
      }));
    },

    /**
     * Seçici bağlam: soruya en uygun kayıtları bulur, token bütçesine sığdırır ve
     * ölçüm için retrieval_logs'a yazar (araştırma sorusunun veri kaynağı).
     */
    async context(ctx: AccessContext, input: ContextInput, channel: "api" | "mcp") {
      const started = performance.now();
      const budget = input.tokenBudget ?? config.defaultTokenBudget;
      const scope = await resolveScope(ctx, input.orgId, input.projectId);
      const { hits, mode } = await hybridSearch(ctx, input);
      const packed = packContext(hits, budget);
      const projectTokens = await repo.sumVisibleTokens(db, ctx, scope);
      const usage = {
        tokenBudget: budget,
        candidateCount: hits.length,
        candidateTokens: hits.reduce((s, h) => s + h.tokenCount, 0),
        returnedCount: packed.includedIds.length,
        returnedTokens: packed.usedTokens,
        projectTokens,
        droppedCount: packed.droppedCount,
      };
      await repo.insertRetrievalLog(db, {
        userId: ctx.userId,
        orgId: scope.orgId ?? null,
        projectId: scope.projectId ?? null,
        channel,
        mode,
        query: input.query,
        latencyMs: Math.round(performance.now() - started),
        ...usage,
      });
      return { context: packed.text, ids: packed.includedIds, mode, usage };
    },

    async get(ctx: AccessContext, id: string) {
      const memory = await repo.getVisibleMemory(db, ctx, id);
      if (!memory) throw new NotFound("Kayıt bulunamadı");
      return memory;
    },

    async recent(ctx: AccessContext, opts: { orgId?: string; projectId?: string; limit: number }) {
      const scope = await resolveScope(ctx, opts.orgId, opts.projectId);
      return repo.listRecentMemories(db, ctx, { ...scope, limit: opts.limit });
    },

    async remove(ctx: AccessContext, id: string) {
      if (!(await repo.softDeleteMemory(db, ctx.userId, id))) {
        throw new NotFound("Kayıt bulunamadı veya silme yetkiniz yok");
      }
    },

    stats: (ctx: AccessContext) => repo.retrievalStats(db, ctx.userId),
  };
}

type Hit = repo.Memory & { score: number; matchedBy: string[]; similarity: number | null };

export type MemoryService = ReturnType<typeof memoryService>;
