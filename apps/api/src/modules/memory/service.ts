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
  redactDeep,
  extractSearchTerms,
  matchTerms,
  embeddingText,
  chunkContentOffset,
  type AccessContext,
  type ContextInput,
  type IngestBatchInput,
  type SearchInput,
} from "@mindcore/core";
import * as repo from "@mindcore/db";
import type { Deps } from "../../deps.ts";
import { projectsService } from "../projects/service.ts";
import { relatedCodeSection } from "../code-graph/context.ts";
import { linkNewMemories } from "../code-graph/links.ts";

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

    const vector = new Map(semantic.map((h) => [h.id, h]));
    const fused = fuseRankings({ keyword: keyword.map((h) => h.id), semantic: semantic.map((h) => h.id) });
    const byId = new Map<string, repo.Memory>(keyword.map((h) => [h.id, h]));
    const missing = fused.filter((f) => !byId.has(f.id)).map((f) => f.id);
    for (const m of await repo.getVisibleMemories(db, ctx, missing)) byId.set(m.id, m);

    // Tür ağırlığı sıralamadan önce uygulanır: kısa karar kaydı, aynı konudaki uzun sohbetin önüne geçsin.
    const hits = fused
      .flatMap((f) => {
        const memory = byId.get(f.id);
        const v = vector.get(f.id);
        return memory
          ? [
              {
                ...memory,
                score: f.score * (KIND_WEIGHT[memory.kind] ?? 1),
                matchedBy: f.sources,
                similarity: v?.similarity ?? null,
                chunkIndex: v?.chunkIndex ?? null,
              },
            ]
          : [];
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, input.limit);
    return { hits, mode };
  }

  /** Paylaşılan kayıtların kime ait olduğu görünsün (yalnızca zaten görünür kayıtlar için çağrılır). */
  async function withOwnerNames(items: repo.Memory[]) {
    const names = await repo.displayNames(db, [...new Set(items.map((m) => m.ownerUserId))]);
    return items.map((m) => ({ ...m, ownerName: names.get(m.ownerUserId) ?? null }));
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
            title: input.session.title ? redactSecrets(input.session.title).text : undefined,
          })
        : null;

      let redactions = 0;
      /** Saklanan her serbest metin alanı maskelenir (içerik, başlık, dosya yolu, etiketler, metadata). */
      const clean = <T,>(v: T): T => {
        const r = redactDeep(v);
        redactions += r.redactions;
        return r.value;
      };
      const rows: repo.NewMemory[] = input.items.map((item) => {
        // Ekip kapsamında teamId verilmemişse projenin ekibi kullanılır.
        const teamId = item.scope === "team" ? (item.teamId ?? project?.teamId ?? undefined) : undefined;
        assertCanWrite(ctx, input.orgId, item.scope, teamId);
        const content = clean(item.content);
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
          title: item.title ? clean(item.title) : null,
          content,
          contentHash: createHash("sha256").update(content).digest("hex"),
          filePath: item.filePath ? clean(item.filePath) : null,
          tags: clean(item.tags),
          metadata: clean(item.metadata),
          tokenCount: estimateTokens(content),
          occurredAt: item.occurredAt ? new Date(item.occurredAt) : null,
        };
      });

      const result = await repo.insertMemories(db, rows);
      if (result.inserted.length > 0) deps.onMemoriesAdded?.();
      linkNewMemories(db, project?.id, result.inserted); // kod grafiği bağları (docs/CODE-GRAPH.md)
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

      // Alaka eşiği: konu dışı sorguda bütçeyi dolduran gürültü yerine boş bağlam.
      const terms = extractSearchTerms(input.query);
      const needTerms = RULE_TERMS(terms.length);
      const floor = deps.embedder?.contextMinSimilarity ?? deps.embedder?.minSimilarity ?? 0;
      const judged = hits.map((h) => {
        const inContent = matchTerms(h.content, terms);
        const matched = matchTerms(embeddingText(h), terms).count;
        const strong =
          (h.similarity !== null && h.similarity >= floor) || (needTerms > 0 && matched >= needTerms);
        const focus =
          h.chunkIndex !== null ? chunkContentOffset(h, h.chunkIndex) : Math.max(0, inContent.first);
        return { hit: h, strong, focus };
      });
      const relevant = judged.filter((j) => j.strong);

      const [visibleProjects, authors] = await Promise.all([
        relevant.length > 0 ? projects.list(ctx) : Promise.resolve([]),
        repo.displayNames(db, [...new Set(relevant.map((j) => j.hit.ownerUserId))]),
      ]);
      const projectName = new Map(visibleProjects.map((p) => [p.id, p.slug]));
      // Kod grafiği eşleşirse kısa "ilgili kod yapısı" bölümü (bütçenin en fazla %20'si).
      const codeSection = scope.projectId
        ? await relatedCodeSection(db, ctx, scope.projectId, input.query, Math.floor(budget * 0.2)).catch(() => "")
        : "";
      const packed = packContext(
        relevant.map(({ hit, focus }) => ({
          ...hit,
          focus,
          projectName: hit.projectId ? (projectName.get(hit.projectId) ?? null) : null,
          author: hit.ownerUserId === ctx.userId ? "ben" : (authors.get(hit.ownerUserId) ?? null),
        })),
        budget - estimateTokens(codeSection),
      );
      const projectTokens = await repo.sumVisibleTokens(db, ctx, scope);
      const usage = {
        tokenBudget: budget,
        candidateCount: hits.length,
        candidateTokens: hits.reduce((s, h) => s + h.tokenCount, 0),
        /** Alaka eşiğini geçemeyen aday sayısı. */
        filteredCount: hits.length - relevant.length,
        returnedCount: packed.includedIds.length,
        returnedTokens: packed.usedTokens,
        projectTokens,
        droppedCount: packed.droppedCount,
        duplicateCount: packed.duplicateCount,
      };
      await repo.insertRetrievalLog(db, {
        userId: ctx.userId,
        orgId: scope.orgId ?? null,
        projectId: scope.projectId ?? null,
        channel,
        mode,
        query: redactSecrets(input.query).text,
        latencyMs: Math.round(performance.now() - started),
        ...usage,
      });
      const context = [packed.text, codeSection].filter(Boolean).join("\n");
      return { context, ids: packed.includedIds, mode, usage };
    },

    async get(ctx: AccessContext, id: string) {
      const memory = await repo.getVisibleMemory(db, ctx, id);
      if (!memory) throw new NotFound("Kayıt bulunamadı");
      return (await withOwnerNames([memory]))[0]!;
    },

    async recent(ctx: AccessContext, opts: { orgId?: string; projectId?: string; limit: number }) {
      const scope = await resolveScope(ctx, opts.orgId, opts.projectId);
      return withOwnerNames(await repo.listRecentMemories(db, ctx, { ...scope, limit: opts.limit }));
    },

    async remove(ctx: AccessContext, id: string) {
      if (!(await repo.softDeleteMemory(db, ctx.userId, id))) {
        throw new NotFound("Kayıt bulunamadı veya silme yetkiniz yok");
      }
    },

    stats: (ctx: AccessContext) => repo.retrievalStats(db, ctx.userId),
  };
}

type Hit = repo.Memory & { score: number; matchedBy: string[]; similarity: number | null; chunkIndex: number | null };

/** Birleşik sıralamada tür ağırlığı (RRF skoruyla çarpılır). Damıtılmış bilgi ham mesajdan değerlidir. */
const KIND_WEIGHT: Record<string, number> = { decision: 1.5, summary: 1.5, note: 1.5 };

/**
 * get_context alaka kuralı. Kayıt bağlama yalnızca şunlardan biriyle girer:
 * - anlamsal benzerlik ≥ embedder.contextMinSimilarity (yoksa minSimilarity),
 * - sorgu terimlerinin en az RULE_TERMS(n) tanesi kayıtta geçiyor (başlık + dosya yolu + içerik).
 * Hiçbiri geçmezse bağlam boş döner (dolgu gönderilmez). Açık arama (search) bu kuralı uygulamaz.
 * "En iyi sonuca göre %X" kuralı bilerek yok: RRF skorları sıkışıktır (1. sıra 1/61, 20. sıra 1/80;
 * hepsi tepenin ≥%76'sı), böyle bir kural tek bir alakalı kayıt varken bütün adayları geri alıyordu.
 */
const RULE_TERMS = (n: number) => (n <= 1 ? n : Math.max(2, Math.ceil(n / 2)));

export type MemoryService = ReturnType<typeof memoryService>;
