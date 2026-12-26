import { createHash, randomBytes } from "node:crypto";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { Transform, type Readable } from "node:stream";
import { AppError, BadRequest, Forbidden, NotFound, type AccessContext } from "@mindcore/core";
import * as repo from "@mindcore/db";
import type { Db } from "@mindcore/db";
import type { Deps } from "../../deps.ts";
import { projectsService } from "../projects/service.ts";
import { IngestError, LIMITS, ingestGraph, ingestSource } from "./ingest.ts";
import { linkMemoriesToCode } from "./links.ts";

export const UPLOAD_TOKEN_PREFIX = "mcu_";
export const UPLOAD_TTL_MS = 10 * 60 * 1000;
/** complete sonrası durum adresi bu süre okunabilir. */
const STATUS_TTL_MS = 24 * 60 * 60 * 1000;

const uploadDir = () => process.env.GRAPH_UPLOAD_DIR || join(tmpdir(), "mindcore-graph-uploads");
const partPath = (uploadId: string, part: "graph" | "source") => join(uploadDir(), `${uploadId}.${part}`);
const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");

/** Panelin ve CLI'nin kullandığı düğüm biçimi. */
export interface NodeView {
  id: string;
  label: string;
  kind: string | null;
  file: string | null;
  line: number | null;
  endLine: number | null;
  community: number | null;
  communityLabel?: string | null;
  degree: number;
}

export const nodeView = (n: repo.CodeNode, communityLabel?: string | null): NodeView => ({
  id: n.nodeId,
  label: n.label,
  kind: n.kind,
  file: n.sourceFile,
  line: n.line,
  endLine: null,
  community: n.community,
  ...(communityLabel !== undefined ? { communityLabel } : {}),
  degree: n.degree,
});

const MAP_MAX_EDGES = 4000;

/** Etki analizinde izlenmeyen yapısal ilişkiler (dosya→sınıf→metot ağacı). */
export const STRUCTURAL = ["contains", "defines", "method", "case_of", "rationale_for"];

type Log = { error: (o: unknown, m: string) => void; info: (o: unknown, m: string) => void };

/* --------------------------------------------------------------- iş kuyruğu */

let chain: Promise<void> = Promise.resolve();
let pendingJobs = 0;
/** Testler için: kuyruktaki işler bitene kadar bekler. */
export const graphJobsIdle = async () => {
  while (pendingJobs > 0) await chain;
};

/** İşler sırayla, tek tek çalışır (bellek ve veritabanı yükü sınırlı kalsın). */
function enqueue(job: () => Promise<void>) {
  pendingJobs++;
  chain = chain
    .then(job)
    .catch(() => {})
    .finally(() => {
      pendingJobs--;
    });
}

/* ------------------------------------------------------------------ servis */

export function codeGraphService(deps: Deps) {
  const { db, config } = deps;
  const projects = projectsService(deps);

  const readable = (ctx: AccessContext, projectId: string) => projects.getAccessible(ctx, projectId);

  /**
   * Kullanıcının görebildiği grafik: `owner` verilirse onunki (açılmamışsa 404; varlığı açığa
   * çıkarılmaz), verilmezse kendi grafiği, o da yoksa üyelere açılmış en yeni grafik.
   */
  async function active(ctx: AccessContext, projectId: string, owner?: string) {
    await readable(ctx, projectId);
    const graphs = await repo.listVisibleGraphs(db, projectId, ctx.userId);
    const snap = owner ? graphs.find((g) => g.createdBy === owner) : graphs[0];
    if (!snap) throw new NotFound("Bu projede kod grafiği yok. Yüklemek için: mindcore graph push (ya da MCP prepare_graph_upload)");
    return snap;
  }

  async function processSnapshot(
    snapshot: repo.CodeSnapshot,
    upload: { id: string; hasGraph: boolean; hasSource: boolean; commitSha: string | null },
    log?: Log,
  ) {
    const started = Date.now();
    try {
      await repo.updateSnapshot(db, snapshot.id, { status: "processing", started: true });
      const stats: Record<string, unknown> = {};
      const patch: Parameters<typeof repo.updateSnapshot>[2] = {};
      if (upload.hasGraph) {
        const g = await ingestGraph(db, snapshot.id, partPath(upload.id, "graph"));
        Object.assign(patch, {
          nodeCount: g.nodeCount,
          edgeCount: g.edgeCount,
          communityCount: g.communityCount,
          graphifyVersion: g.graphifyVersion,
          schemaVersion: g.schemaVersion,
          summary: g.summary,
        });
        stats.droppedEdges = g.droppedEdges;
      }
      if (upload.hasSource) {
        const s = await ingestSource(db, snapshot.id, partPath(upload.id, "source"));
        patch.fileCount = s.fileCount;
        if (!upload.commitSha && s.commitSha) patch.commitSha = s.commitSha;
        stats.skippedFiles = s.skipped;
        stats.redactions = s.redactions;
        stats.sourceBytes = s.bytes;
      }
      stats.durationMs = Date.now() - started;
      await repo.updateSnapshot(db, snapshot.id, { ...patch, stats });
      await repo.activateSnapshot(db, snapshot.projectId, snapshot.createdBy, snapshot.id);
      log?.info({ snapshotId: snapshot.id, ...stats }, "kod grafiği hazır");
      try {
        await linkMemoriesToCode(db, snapshot.projectId, snapshot.id);
      } catch (err) {
        log?.error({ err }, "hafıza-kod bağlama başarısız");
      }
    } catch (err) {
      const message = err instanceof IngestError ? err.message : "İşlem sırasında beklenmeyen bir hata oluştu";
      if (!(err instanceof IngestError)) log?.error({ err, snapshotId: snapshot.id }, "kod grafiği işlenemedi");
      await repo.clearSnapshotData(db, snapshot.id).catch(() => {});
      await repo.updateSnapshot(db, snapshot.id, { status: "failed", error: message, finished: true }).catch(() => {});
    } finally {
      await rm(partPath(upload.id, "graph"), { force: true }).catch(() => {});
      await rm(partPath(upload.id, "source"), { force: true }).catch(() => {});
    }
  }

  async function uploadByToken(token: string) {
    if (!token.startsWith(UPLOAD_TOKEN_PREFIX)) throw new NotFound("Yükleme adresi bulunamadı");
    const upload = await repo.findGraphUpload(db, hashToken(token));
    if (!upload) throw new NotFound("Yükleme adresi bulunamadı");
    return upload;
  }

  function assertWritable(upload: repo.CodeGraphUpload) {
    if (upload.usedAt) throw new AppError(410, "upload_used", "Bu yükleme adresi kullanıldı; yeni bir adres alın");
    if (upload.expiresAt.getTime() <= Date.now()) {
      throw new AppError(410, "upload_expired", "Yükleme adresinin süresi doldu; yeni bir adres alın");
    }
  }

  return {
    /** Tek kullanımlık yükleme adresi (projeyi görebilen = org üyesi yazabilir). */
    async createUpload(ctx: AccessContext, projectId: string) {
      const project = await readable(ctx, projectId);
      if (!ctx.orgs.has(project.orgId)) throw new Forbidden("Bu projeye yazma yetkiniz yok");
      for (const id of await repo.purgeOldGraphUploads(db)) {
        await rm(partPath(id, "graph"), { force: true }).catch(() => {});
        await rm(partPath(id, "source"), { force: true }).catch(() => {});
      }
      const token = UPLOAD_TOKEN_PREFIX + randomBytes(32).toString("base64url");
      const upload = await repo.createGraphUpload(db, {
        tokenHash: hashToken(token),
        projectId: project.id,
        userId: ctx.userId,
        ttlMs: UPLOAD_TTL_MS,
      });
      const uploadUrl = `${config.publicUrl}/v1/graph-uploads/${token}`;
      const h = `-H "Content-Type: application/octet-stream"`;
      return {
        projectId: project.id,
        uploadUrl,
        graphUrl: `${uploadUrl}/graph`,
        sourceUrl: `${uploadUrl}/source`,
        completeUrl: `${uploadUrl}/complete`,
        statusUrl: uploadUrl,
        expiresAt: upload.expiresAt,
        limits: { ...LIMITS },
        commands: {
          graph: `gzip -c graphify-out/graph.json | curl -fsS -X PUT ${h} --data-binary @- "${uploadUrl}/graph"`,
          source: `git archive --format=tar.gz HEAD | curl -fsS -X PUT ${h} -H "X-Mindcore-Commit: $(git rev-parse HEAD)" --data-binary @- "${uploadUrl}/source"`,
          complete: `curl -fsS -X POST "${uploadUrl}/complete"`,
          status: `curl -fsS "${uploadUrl}"`,
        },
      };
    },

    /** PUT gövdesini geçici dosyaya akıtır; sınır aşılırsa 413. */
    async receivePart(
      token: string,
      part: "graph" | "source",
      body: Readable,
      opts: { contentLength?: number; commitSha?: string },
    ) {
      const upload = await uploadByToken(token);
      assertWritable(upload);
      const limit = part === "graph" ? LIMITS.graphCompressedBytes : LIMITS.sourceCompressedBytes;
      const what = part === "graph" ? "graph.json" : "Kaynak arşivi";
      const tooLarge = () =>
        new AppError(413, "payload_too_large", `${what} ${Math.round(limit / 1048576)} MiB sınırını aşıyor`);
      if (opts.contentLength !== undefined && opts.contentLength > limit) throw tooLarge();
      if (opts.commitSha !== undefined && !/^[0-9a-f]{7,64}$/i.test(opts.commitSha)) {
        throw new BadRequest("X-Mindcore-Commit geçersiz (hex commit SHA bekleniyor)");
      }
      await mkdir(uploadDir(), { recursive: true });
      const final = partPath(upload.id, part);
      const tmp = `${final}.${randomBytes(4).toString("hex")}.tmp`;
      let size = 0;
      let exceeded = false;
      const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          size += chunk.length;
          if (size > limit) {
            exceeded = true;
            cb(new Error("limit"));
          } else cb(null, chunk);
        },
      });
      try {
        await pipeline(body, counter, createWriteStream(tmp));
      } catch (err) {
        await rm(tmp, { force: true }).catch(() => {});
        if (exceeded) throw tooLarge();
        throw err;
      }
      if (size === 0) {
        await rm(tmp, { force: true });
        throw new BadRequest("Gövde boş");
      }
      await rename(tmp, final);
      await repo.setGraphUploadPart(db, upload.id, part, size, part === "source" ? (opts.commitSha?.toLowerCase() ?? null) : null);
      return { received: part, bytes: size };
    },

    /** Yüklemeyi kapatır ve işlemeyi arka planda başlatır. Adres bundan sonra yükleme için geçersizdir. */
    async complete(token: string, log?: Log) {
      const upload = await uploadByToken(token);
      assertWritable(upload);
      const exists = (p: string) => stat(p).then(() => true, () => false);
      const hasGraph = upload.graphSize !== null && (await exists(partPath(upload.id, "graph")));
      const hasSource = upload.sourceSize !== null && (await exists(partPath(upload.id, "source")));
      if (!hasGraph && !hasSource) throw new BadRequest("Önce graph.json ya da kaynak arşivi yükleyin");
      const snapshot = await repo.createSnapshot(db, {
        projectId: upload.projectId,
        createdBy: upload.userId,
        hasGraph,
        hasSource,
        commitSha: upload.commitSha,
      });
      if (!snapshot) throw new AppError(409, "graph_busy", "Bu projede işlenmekte olan bir yükleme var; bitince tekrar deneyin");
      if (!(await repo.consumeGraphUpload(db, upload.id))) {
        await db.query("DELETE FROM code_graph_snapshots WHERE id = $1", [snapshot.id]);
        throw new AppError(410, "upload_used", "Bu yükleme adresi kullanıldı ya da süresi doldu");
      }
      await repo.attachUploadSnapshot(db, upload.id, snapshot.id);
      enqueue(() => processSnapshot(snapshot, { id: upload.id, hasGraph, hasSource, commitSha: upload.commitSha }, log));
      return { snapshotId: snapshot.id, status: "pending" as const };
    },

    /** Yükleme adresiyle durum (24 saat okunabilir). */
    async uploadStatus(token: string) {
      const upload = await uploadByToken(token);
      if (Date.now() - upload.createdAt.getTime() > STATUS_TTL_MS) throw new NotFound("Yükleme adresi bulunamadı");
      const snap = upload.snapshotId ? await repo.getSnapshot(db, upload.snapshotId) : null;
      return {
        status: snap ? snap.status : upload.usedAt ? "failed" : "awaiting_upload",
        snapshotId: upload.snapshotId,
        error: snap?.error ?? null,
        graphReceived: upload.graphSize !== null,
        sourceReceived: upload.sourceSize !== null,
        expiresAt: upload.expiresAt,
        nodeCount: snap?.nodeCount ?? 0,
        edgeCount: snap?.edgeCount ?? 0,
        fileCount: snap?.fileCount ?? 0,
        stats: snap?.stats ?? {},
      };
    },

    /** Panel özeti. Kullanıcının görebildiği grafik yoksa 404. */
    async summary(ctx: AccessContext, projectId: string, owner?: string) {
      await readable(ctx, projectId);
      const [graphs, ownPending] = await Promise.all([
        repo.listVisibleGraphs(db, projectId, ctx.userId),
        repo.getLatestPendingSnapshot(db, projectId, ctx.userId),
      ]);
      const act = owner ? graphs.find((g) => g.createdBy === owner) : graphs[0];
      // Başkasının grafiğine bakarken kendi yüklemesinin durumu karışmaz.
      const pending = owner && owner !== ctx.userId ? null : ownPending;
      const mine = (act?.createdBy ?? ctx.userId) === ctx.userId;
      if (!act && !pending) throw new NotFound("Bu projede kod grafiği yok");
      const sum = (act?.summary ?? {}) as {
        hubs?: Array<{ nodeId: string; label: string; kind: string | null; file: string | null; line: number | null; degree: number; community: number | null }>;
        communities?: Array<{ id: number; name: string | null; size: number; top: Array<{ nodeId: string; label: string; degree: number }> }>;
        relations?: Record<string, number>;
        confidence?: Record<string, number>;
      };
      return {
        projectId,
        snapshotId: act?.id ?? null,
        status: pending && pending.status !== "failed" ? pending.status : (act?.status ?? pending!.status),
        error: pending?.status === "failed" ? pending.error : null,
        nodeCount: act?.nodeCount ?? 0,
        edgeCount: act?.edgeCount ?? 0,
        fileCount: act?.fileCount ?? 0,
        communityCount: act?.communityCount ?? 0,
        graphifyVersion: act?.graphifyVersion ?? null,
        commitSha: act?.commitSha ?? null,
        uploadedAt: (act ?? pending!).createdAt,
        processedAt: act?.finishedAt ?? null,
        hasGraph: act?.hasGraph ?? false,
        hasSource: act?.hasSource ?? false,
        canManage: mine,
        mine,
        shared: act?.shared ?? false,
        ownerName: act?.ownerName ?? null,
        graphs: graphs.map((g) => ({
          ownerId: g.createdBy,
          ownerName: g.ownerName,
          mine: g.createdBy === ctx.userId,
          shared: g.shared,
          uploadedAt: g.createdAt,
        })),
        topHubs: (sum.hubs ?? []).map((h) => ({
          id: h.nodeId,
          label: h.label,
          kind: h.kind,
          file: h.file,
          line: h.line,
          endLine: null,
          community: h.community,
          degree: h.degree,
        })),
        subsystems: (sum.communities ?? []).map((c) => ({
          id: c.id,
          label: c.name ?? `#${c.id}`,
          size: c.size,
          nodes: (c.top ?? []).map((t) => ({ id: t.nodeId, label: t.label, degree: t.degree })),
        })),
        relations: sum.relations ?? {},
        confidence: sum.confidence ?? {},
        stats: act?.stats ?? {},
        pending: pending
          ? { snapshotId: pending.id, status: pending.status, error: pending.error, createdAt: pending.createdAt }
          : null,
      };
    },

    /** Kendi grafiğini organizasyon üyelerine açar ya da yeniden yalnız kendine kapatır. */
    async setShared(ctx: AccessContext, projectId: string, shared: boolean) {
      await readable(ctx, projectId);
      if (!(await repo.setGraphShared(db, projectId, ctx.userId, shared))) {
        throw new NotFound("Bu projede size ait hazır bir kod grafiği yok");
      }
      return { shared };
    },

    /** Kullanıcının gördüğü hazır grafik ve (varsa) kendi işlenen/başarısız son yüklemesi. */
    async snapshots(ctx: AccessContext, projectId: string) {
      await readable(ctx, projectId);
      const [graphs, pending] = await Promise.all([
        repo.listVisibleGraphs(db, projectId, ctx.userId),
        repo.getLatestPendingSnapshot(db, projectId, ctx.userId),
      ]);
      return { active: graphs[0] ?? null, pending };
    },

    /** Kullanıcının gördüğü hazır grafik (yoksa 404) — MCP araçları. */
    requireActive: (ctx: AccessContext, projectId: string) => active(ctx, projectId),

    async search(ctx: AccessContext, projectId: string, q: string, limit: number, kind?: string, owner?: string) {
      const snap = await active(ctx, projectId, owner);
      return searchNodes(db, snap.id, q, limit, kind);
    },

    /** Paneldeki harita: en bağlantılı düğümler ve aralarındaki bağlantılar (uçlar `nodes` sırasıdır). */
    async map(ctx: AccessContext, projectId: string, opts: { limit: number; community?: number; owner?: string }) {
      const snap = await active(ctx, projectId, opts.owner);
      const { nodes, total } = await repo.getTopCodeNodes(db, snap.id, opts);
      const place = new Map(nodes.map((n, i) => [n.idx, i]));
      const edges = await repo.getEdgesAmong(db, snap.id, [...place.keys()], MAP_MAX_EDGES);
      return {
        snapshotId: snap.id,
        total,
        nodes: nodes.map((n) => nodeView(n)),
        edges: edges.map(([a, b]) => [place.get(a)!, place.get(b)!]),
      };
    },

    async nodeDetail(ctx: AccessContext, projectId: string, ref: string, neighborLimit = 50, owner?: string) {
      const snap = await active(ctx, projectId, owner);
      const found = await repo.findCodeNodes(db, snap.id, ref, 2);
      if (found.length !== 1) throw new NotFound("Düğüm bulunamadı");
      return describeNode(deps, ctx, projectId, snap.id, found[0]!, neighborLimit);
    },

    async readFile(ctx: AccessContext, projectId: string, path: string, from?: number, to?: number, owner?: string) {
      const snap = await active(ctx, projectId, owner);
      return readFileFrom(db, snap, path, from, to, 2000);
    },

    async grep(
      ctx: AccessContext,
      projectId: string,
      q: { pattern: string; regex?: boolean; caseSensitive?: boolean; path?: string; limit: number; owner?: string },
    ) {
      const snap = await active(ctx, projectId, q.owner);
      if (!snap.hasSource) throw new NotFound("Bu grafikle kaynak kod yüklenmedi");
      if (q.regex) {
        try {
          new RegExp(q.pattern);
        } catch {
          throw new BadRequest("Geçersiz düzenli ifade");
        }
      }
      const esc = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
      try {
        const hits = await repo.grepCode(db, snap.id, {
          pattern: q.regex ? q.pattern : `%${esc(q.pattern)}%`,
          regex: !!q.regex,
          caseSensitive: !!q.caseSensitive,
          pathPrefix: q.path ? esc(q.path.replace(/\\/g, "/").replace(/^\.?\//, "")) : undefined,
          limit: q.limit,
        });
        return hits.map((h) => ({
          path: h.path,
          line: h.line,
          text: clip(h.text),
          before: h.before === null ? [] : [clip(h.before)],
          after: h.after === null ? [] : [clip(h.after)],
        }));
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === "57014") throw new AppError(422, "search_timeout", "Arama zaman aşımına uğradı; deseni daraltın");
        if (code === "2201B") throw new BadRequest("Geçersiz düzenli ifade");
        throw err;
      }
    },

    /** Yalnız kendi grafiğini siler; başkasının paylaştığı grafiğe dokunulamaz. */
    async remove(ctx: AccessContext, projectId: string) {
      await readable(ctx, projectId);
      if ((await repo.deleteOwnGraph(db, projectId, ctx.userId)) === 0) {
        throw new NotFound("Bu projede size ait bir kod grafiği yok");
      }
    },
  };
}

const clip = (s: string, n = 300) => (s.length > n ? s.slice(0, n) + "…" : s);

export async function readFileFrom(
  db: Db,
  snap: repo.CodeSnapshot,
  path: string,
  from: number | undefined,
  to: number | undefined,
  maxLines: number,
) {
  if (!snap.hasSource) throw new NotFound("Bu grafikle kaynak kod yüklenmedi (mindcore graph push kaynakla birlikte gönderir)");
  const { file, candidates } = await repo.findCodeFile(db, snap.id, path);
  if (!file) {
    throw new NotFound(candidates.length > 1 ? `Birden fazla dosya eşleşti: ${candidates.join(", ")}` : `Dosya bulunamadı: ${path}`);
  }
  const lines = file.content.split("\n");
  if (lines.length > 0 && lines.at(-1) === "") lines.pop();
  const start = Math.max(1, from ?? 1);
  const want = to ?? lines.length;
  const end = Math.min(lines.length, want, start + maxLines - 1);
  return {
    path: file.path,
    language: file.language,
    from: start,
    to: Math.max(start - 1, end),
    totalLines: lines.length,
    content: lines.slice(start - 1, end).join("\n"),
    truncated: end < Math.min(want, lines.length),
    commitSha: snap.commitSha,
  };
}

export async function searchNodes(db: Db, snapshotId: string, q: string, limit: number, kind?: string) {
  const clean = q.trim().slice(0, 200);
  if (!clean) return [];
  const terms = [
    ...new Set(
      clean
        .split(/[^\p{L}\p{N}_./#-]+/u)
        .map((t) => t.toLowerCase())
        .filter((t) => t.length >= 2),
    ),
  ].slice(0, 8);
  const esc = (t: string) => t.replace(/[\\%_]/g, (c) => `\\${c}`);
  const patterns = [...new Set([clean.toLowerCase(), ...terms])].map((t) => `%${esc(t)}%`);
  const hits = await repo.searchCodeNodes(db, snapshotId, { exact: clean, patterns, limit, kind });
  return hits.map((h) => ({ ...nodeView(h), score: Math.round(h.score * 100) / 100 }));
}

export type NeighborView = {
  direction: "in" | "out";
  relation: string;
  confidence: string | null;
  confidenceScore: number | null;
  line: number | null;
  node: NodeView;
};

/** Düğüm + komşular + bağlı hafızalar (REST ve MCP code_explain ortak). */
export async function describeNode(
  deps: Deps,
  ctx: AccessContext,
  projectId: string,
  snapshotId: string,
  node: repo.CodeNode,
  neighborLimit: number,
) {
  const { db } = deps;
  const [out, inc, community] = await Promise.all([
    repo.getCodeEdges(db, snapshotId, [node.idx], "out", { limit: neighborLimit }),
    repo.getCodeEdges(db, snapshotId, [node.idx], "in", { limit: neighborLimit }),
    node.community !== null ? repo.getCommunity(db, snapshotId, node.community) : Promise.resolve(null),
  ]);
  const others = await repo.getCodeNodesByIdx(db, snapshotId, [...out.map((e) => e.dst), ...inc.map((e) => e.src)]);
  const neighbors: NeighborView[] = [];
  for (const [dir, list] of [["out", out], ["in", inc]] as const) {
    for (const e of list) {
      const other = others.get(dir === "out" ? e.dst : e.src);
      if (!other) continue;
      neighbors.push({
        direction: dir,
        relation: e.relation,
        confidence: e.confidence,
        confidenceScore: e.confidenceScore,
        line: e.line,
        node: nodeView(other),
      });
    }
  }
  const keys = [...new Set([node.nodeKey, node.sourceFile].filter((k): k is string => !!k))];
  const memories = await repo.linkedMemoriesForKeys(db, ctx, projectId, keys, 10);
  return {
    node: {
      ...nodeView(node, community?.name ?? null),
      inDegree: node.inDegree,
      outDegree: node.outDegree,
      nodeKey: node.nodeKey,
    },
    neighbors,
    neighborTotal: node.degree,
    memories: memories.map((m) => ({
      id: m.id,
      title: m.title,
      kind: m.kind,
      snippet: m.snippet,
      occurredAt: m.occurredAt,
      filePath: m.filePath,
      linkKind: m.linkKind,
      nodeKey: m.nodeKey,
    })),
  };
}

export type CodeGraphService = ReturnType<typeof codeGraphService>;
