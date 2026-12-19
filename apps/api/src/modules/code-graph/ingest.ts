import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { open } from "node:fs/promises";
import { createGunzip } from "node:zlib";
import { redactSecrets } from "@mindcore/core";
import * as repo from "@mindcore/db";
import type { Db } from "@mindcore/db";
import { JsonStreamError, NodeLinkParser } from "./json-stream.ts";
import { commonDirPrefix, isDeniedPath, languageOf, normalizeRepoPath, parseLine } from "./paths.ts";
import { readTar, TarError } from "./tar.ts";

/** Sınırlar (docs/CODE-GRAPH.md). Testler küçültebilsin diye nesne. */
export const LIMITS = {
  graphCompressedBytes: 64 * 1024 * 1024,
  graphBytes: 512 * 1024 * 1024,
  maxNodes: 500_000,
  maxLinks: 1_500_000,
  sourceCompressedBytes: 256 * 1024 * 1024,
  sourceBytes: 1024 * 1024 * 1024,
  maxFiles: 50_000,
  maxFileBytes: 1024 * 1024,
};

/** Kullanıcıya gösterilebilir ingest hatası (iç hatalar genel mesajla gizlenir). */
export class IngestError extends Error {}

const SUPPORTED_SCHEMA = 1;
const BATCH = 5000;

async function isGzip(path: string): Promise<boolean> {
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(2);
    const { bytesRead } = await fh.read(buf, 0, 2, 0);
    return bytesRead === 2 && buf[0] === 0x1f && buf[1] === 0x8b;
  } finally {
    await fh.close();
  }
}

/** Dosyayı (gerekirse gzip açarak) bayt sınırıyla okur. */
async function* readMaybeGzip(path: string, maxBytes: number, what: string): AsyncGenerator<Buffer> {
  const raw = createReadStream(path, { highWaterMark: 1024 * 1024 });
  const stream = (await isGzip(path)) ? raw.pipe(createGunzip()) : raw;
  let total = 0;
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      total += chunk.length;
      if (total > maxBytes) throw new IngestError(`${what} açılmış hâliyle ${Math.round(maxBytes / 1048576)} MiB sınırını aşıyor`);
      yield chunk;
    }
  } catch (err) {
    if ((err as { code?: string }).code?.startsWith("Z_")) throw new IngestError(`${what}: gzip verisi bozuk`);
    throw err;
  } finally {
    raw.destroy();
  }
}

const str = (v: unknown, max: number): string | null => {
  if (v === null || v === undefined) return null;
  const s = (typeof v === "string" ? v : typeof v === "number" ? String(v) : null)?.replace(/\u0000/g, "");
  if (s === undefined || s === null) return null;
  return s.length > max ? s.slice(0, max) : s;
};

const intOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && Math.abs(v) < 2 ** 31 ? v : null;

export interface GraphIngestResult {
  nodeCount: number;
  edgeCount: number;
  communityCount: number;
  graphifyVersion: string | null;
  schemaVersion: number | null;
  summary: Record<string, unknown>;
  droppedEdges: number;
}

/** graph.json'ı akış hâlinde okuyup snapshot'a yazar. */
export async function ingestGraph(db: Db, snapshotId: string, path: string): Promise<GraphIngestResult> {
  const ids = new Map<string, number>();
  const defined: boolean[] = [];
  const communityNames = new Map<number, string>();
  let prefix: string | null = null;
  let graphMeta: Record<string, unknown> = {};
  let nodeCount = 0;
  let linkCount = 0;
  let selfOrBad = 0;

  const idxOf = (id: string) => {
    let i = ids.get(id);
    if (i === undefined) {
      i = ids.size;
      ids.set(id, i);
    }
    return i;
  };
  const relPath = (v: unknown): string | null => {
    const s = str(v, 2000);
    if (!s) return null;
    const { path: p, absolute } = normalizeRepoPath(s);
    if (absolute && p) prefix = commonDirPrefix(prefix, p);
    return p || null;
  };

  let nodes: repo.NodeBatch = { idx: [], nodeId: [], label: [], kind: [], sourceFile: [], line: [], community: [] };
  let edges: repo.EdgeBatch = { src: [], dst: [], relation: [], confidence: [], confidenceScore: [], sourceFile: [], line: [] };

  const parser = new NodeLinkParser({
    onMeta(key, value) {
      if (key === "graph" && value && typeof value === "object") graphMeta = value as Record<string, unknown>;
    },
    onNode(n) {
      const id = str(n.id, 1000);
      if (id === null) return;
      const i = idxOf(id);
      if (defined[i]) return; // yinelenen kimlik
      defined[i] = true;
      if (++nodeCount > LIMITS.maxNodes) throw new IngestError(`Grafik ${LIMITS.maxNodes} düğüm sınırını aşıyor`);
      const community = intOrNull(n.community);
      const cname = str(n.community_name, 200);
      if (community !== null && cname && !communityNames.has(community)) communityNames.set(community, cname);
      nodes.idx.push(i);
      nodes.nodeId.push(id);
      nodes.label.push(str(n.label, 500) || id.slice(0, 500));
      nodes.kind.push(str(n.file_type ?? n.type ?? n.kind, 40));
      nodes.sourceFile.push(relPath(n.source_file));
      nodes.line.push(parseLine(n.source_location));
      nodes.community.push(community);
    },
    onLink(l) {
      const s = str(l.source, 1000);
      const t = str(l.target, 1000);
      if (s === null || t === null) {
        selfOrBad++;
        return;
      }
      if (++linkCount > LIMITS.maxLinks) throw new IngestError(`Grafik ${LIMITS.maxLinks} bağlantı sınırını aşıyor`);
      const score = typeof l.confidence_score === "number" && Number.isFinite(l.confidence_score) ? l.confidence_score : null;
      edges.src.push(idxOf(s));
      edges.dst.push(idxOf(t));
      edges.relation.push(str(l.relation, 100) || "related");
      edges.confidence.push(str(l.confidence, 20)?.toUpperCase() ?? null);
      edges.confidenceScore.push(score);
      edges.sourceFile.push(relPath(l.source_file));
      edges.line.push(parseLine(l.source_location));
    },
  });

  const flush = async (force: boolean) => {
    if (nodes.idx.length >= BATCH || (force && nodes.idx.length > 0)) {
      const b = nodes;
      nodes = { idx: [], nodeId: [], label: [], kind: [], sourceFile: [], line: [], community: [] };
      await repo.insertCodeNodes(db, snapshotId, b);
    }
    if (edges.src.length >= BATCH || (force && edges.src.length > 0)) {
      const b = edges;
      edges = { src: [], dst: [], relation: [], confidence: [], confidenceScore: [], sourceFile: [], line: [] };
      await repo.insertCodeEdges(db, snapshotId, b);
    }
  };

  const decoder = new TextDecoder("utf-8");
  try {
    for await (const chunk of readMaybeGzip(path, LIMITS.graphBytes, "graph.json")) {
      parser.push(decoder.decode(chunk, { stream: true }));
      await flush(false);
    }
    parser.push(decoder.decode());
    parser.end();
  } catch (err) {
    if (err instanceof JsonStreamError) throw new IngestError(err.message);
    throw err;
  }
  await flush(true);

  const schemaVersion = intOrNull(graphMeta.schema_version);
  if (schemaVersion !== null && schemaVersion > SUPPORTED_SCHEMA) {
    throw new IngestError(`Desteklenmeyen graphify schema_version: ${schemaVersion} (desteklenen: ${SUPPORTED_SCHEMA})`);
  }
  if (nodeCount === 0) throw new IngestError("graph.json'da düğüm yok (graphify çıktısı mı?)");

  const missing: number[] = [];
  for (let i = 0; i < ids.size; i++) if (!defined[i]) missing.push(i);
  const droppedEdges = (await repo.deleteEdgesForMissing(db, snapshotId, missing)) + selfOrBad;

  const fin = await repo.finalizeCodeGraph(db, snapshotId, { stripPrefix: prefix || null, communityNames });
  return {
    nodeCount,
    edgeCount: fin.edgeCount,
    communityCount: fin.communityCount,
    graphifyVersion: str(graphMeta.graphify_version, 50),
    schemaVersion,
    summary: fin.summary,
    droppedEdges,
  };
}

export interface SourceIngestResult {
  fileCount: number;
  commitSha: string | null;
  skipped: { denied: number; binary: number; tooLarge: number; other: number };
  redactions: number;
  bytes: number;
}

/** git archive tar(.gz) arşivini okuyup metin dosyalarını (maskelenmiş) snapshot'a yazar. */
export async function ingestSource(db: Db, snapshotId: string, path: string): Promise<SourceIngestResult> {
  const skipped = { denied: 0, binary: 0, tooLarge: 0, other: 0 };
  let redactions = 0;
  let fileCount = 0;
  let entries = 0;
  let bytes = 0;
  let commitSha: string | null = null;
  let batch: repo.FileBatch = { path: [], content: [], sha256: [], size: [], lineCount: [], language: [] };
  let batchBytes = 0;
  const seen = new Set<string>();

  const flush = async () => {
    if (batch.path.length === 0) return;
    const b = batch;
    batch = { path: [], content: [], sha256: [], size: [], lineCount: [], language: [] };
    batchBytes = 0;
    await repo.insertCodeFiles(db, snapshotId, b);
  };

  const decoder = new TextDecoder("utf-8");
  try {
    await readTar(readMaybeGzip(path, LIMITS.sourceBytes, "Kaynak arşivi"), {
      onGlobal(h) {
        if (h.comment && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(h.comment)) commitSha = h.comment;
      },
      wantContent(p, size) {
        return size <= LIMITS.maxFileBytes && !isDeniedPath(normalizeRepoPath(p).path);
      },
      async onEntry(e) {
        if (e.type !== "file") return;
        if (++entries > LIMITS.maxFiles) throw new IngestError(`Kaynak arşivi ${LIMITS.maxFiles} dosya sınırını aşıyor`);
        const rel = normalizeRepoPath(e.path).path;
        if (!rel || seen.has(rel)) return void skipped.other++;
        if (isDeniedPath(rel)) return void skipped.denied++;
        if (e.size > LIMITS.maxFileBytes || !e.content) return void skipped.tooLarge++;
        if (e.content.includes(0)) return void skipped.binary++;
        seen.add(rel);
        const r = redactSecrets(decoder.decode(e.content));
        redactions += r.redactions;
        const text = r.text;
        batch.path.push(rel);
        batch.content.push(text);
        batch.sha256.push(createHash("sha256").update(e.content).digest("hex"));
        batch.size.push(e.size);
        batch.lineCount.push(text.length === 0 ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0));
        batch.language.push(languageOf(rel));
        fileCount++;
        bytes += e.size;
        batchBytes += text.length;
        if (batch.path.length >= 500 || batchBytes >= 8 * 1024 * 1024) await flush();
      },
    });
  } catch (err) {
    if (err instanceof TarError) throw new IngestError(err.message);
    throw err;
  }
  await flush();
  return { fileCount, commitSha, skipped, redactions, bytes };
}
