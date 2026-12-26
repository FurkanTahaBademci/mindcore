/**
 * Kod grafiği (graphify) uçları için tipler ve çağrılar. Sözleşme: docs/CODE-GRAPH.md.
 *
 * Arka uç yanıt biçimleri küçük farklarla gelebilir (ör. `{ items }` ya da düz dizi,
 * `sourceFile` ya da `file`). Bu yüzden her yanıt burada tek bir biçime normalize edilir;
 * sayfalar yalnızca buradaki tiplere bakar. Biçim değişirse yalnızca bu dosya düzenlenir.
 */
import { ApiError, request } from "./api.tsx";

export type GraphStatus = "pending" | "processing" | "ready" | "failed";
export type Confidence = "EXTRACTED" | "INFERRED" | "AMBIGUOUS";

export interface GraphNode {
  id: string;
  label: string;
  /** Düğüm türü (graphify `file_type` / tür): "function", "class", "file"… */
  kind: string | null;
  file: string | null;
  line: number | null;
  endLine: number | null;
  community: string | null;
  communityLabel: string | null;
  degree: number | null;
}

export interface Subsystem {
  id: string;
  label: string;
  size: number;
  /** Alt sistemin öne çıkan düğümleri (arka uç verirse). */
  nodes: GraphNode[];
}

/** Hangi grafik: projedeki varsayılan (kendi grafiği, yoksa en yeni açılan) ya da `owner`ın grafiği. */
export interface GraphRef {
  projectId: string;
  owner?: string;
}

/** Projede kullanıcının görebildiği bir grafik. */
export interface GraphOwner {
  ownerId: string;
  ownerName: string;
  mine: boolean;
  shared: boolean;
}

export interface GraphSummary {
  status: GraphStatus;
  error: string | null;
  nodeCount: number;
  edgeCount: number;
  fileCount: number | null;
  graphifyVersion: string | null;
  commitSha: string | null;
  uploadedAt: string | null;
  hasSource: boolean | null;
  topHubs: GraphNode[];
  subsystems: Subsystem[];
  /** Silme/yükleme yetkisi; arka uç bildirmezse `null` (düğme gösterilir, 403 gelirse bildirilir). */
  canManage: boolean | null;
  /** Gösterilen grafik kullanıcının kendisinin mi. */
  mine: boolean;
  /** Organizasyon üyelerine açık mı. */
  shared: boolean;
  ownerName: string | null;
  graphs: GraphOwner[];
}

/** Harita: `edges` uçları `nodes` dizisindeki sıradır. */
export interface GraphMapData {
  nodes: GraphNode[];
  edges: [number, number][];
  /** Süzgece uyan toplam düğüm (gösterilenden fazla olabilir). */
  total: number;
}

export interface Neighbor {
  direction: "out" | "in";
  relation: string;
  confidence: Confidence;
  confidenceScore: number | null;
  node: GraphNode;
}

export interface LinkedMemory {
  id: string;
  title: string | null;
  kind: string | null;
  snippet: string | null;
  occurredAt: string | null;
}

export interface NodeDetail {
  node: GraphNode;
  neighbors: Neighbor[];
  /** Arka uç komşuları kırptıysa toplam sayı. */
  neighborTotal: number | null;
  memories: LinkedMemory[];
}

export interface CodeFile {
  path: string;
  /** 1 tabanlı ilk satır numarası. */
  from: number;
  lines: string[];
  totalLines: number | null;
  commitSha: string | null;
}

export interface CodeHit {
  path: string;
  line: number;
  text: string;
  before: string[];
  after: string[];
}

/* ---------- Normalize yardımcıları ---------- */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : typeof v === "number" ? String(v) : null);
const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};
const pick = (o: Obj, ...keys: string[]) => {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k];
  return undefined;
};

/** Dizi ya da `{ items | nodes | hits | results }` sarmalı. */
function list(v: unknown, ...keys: string[]): unknown[] {
  if (Array.isArray(v)) return v;
  if (isObj(v)) for (const k of [...keys, "items", "results"]) if (Array.isArray(v[k])) return v[k] as unknown[];
  return [];
}

/** graphify `source_location`: "L12", "L12-L30", "12:4", "12-30" ya da sayı. */
function parseLocation(v: unknown): { line: number | null; endLine: number | null } {
  if (typeof v === "number") return { line: v, endLine: null };
  if (isObj(v)) return { line: num(pick(v, "line", "start", "startLine")), endLine: num(pick(v, "endLine", "end")) };
  if (typeof v !== "string") return { line: null, endLine: null };
  const m = /L?(\d+)(?::\d+)?(?:\s*[-–]\s*L?(\d+))?/.exec(v);
  return m ? { line: Number(m[1]), endLine: m[2] ? Number(m[2]) : null } : { line: null, endLine: null };
}

export function toNode(v: unknown): GraphNode {
  const o = isObj(v) ? v : {};
  const loc = parseLocation(pick(o, "sourceLocation", "source_location", "location"));
  const id = str(pick(o, "id", "nodeId", "key")) ?? "";
  return {
    id,
    label: str(pick(o, "label", "name")) ?? id,
    kind: str(pick(o, "kind", "type", "fileType", "file_type")),
    file: str(pick(o, "file", "sourceFile", "source_file", "path")),
    line: num(pick(o, "line", "startLine")) ?? loc.line,
    endLine: num(pick(o, "endLine")) ?? loc.endLine,
    community: str(pick(o, "community", "communityId", "subsystem")),
    communityLabel: str(pick(o, "communityLabel", "subsystemLabel", "communityName")),
    degree: num(pick(o, "degree", "connections", "edgeCount")),
  };
}

const STATUSES: GraphStatus[] = ["pending", "processing", "ready", "failed"];
const CONFIDENCES: Confidence[] = ["EXTRACTED", "INFERRED", "AMBIGUOUS"];

/** graphify ad üretmediyse ("#3", "Community 3") alt sistem en bağlantılı bileşeniyle anılır. */
function subsystemLabel(id: string, name: string | null, top?: string): string {
  if (name && !/^(#|Community )\d+$/i.test(name)) return name;
  return top ? `${top} çevresi` : `Alt sistem ${id}`;
}

function toSummary(v: unknown): GraphSummary {
  // `{ graph: {...} }` ya da `{ snapshot: {...} }` sarmalını da kabul et.
  const root = isObj(v) ? v : {};
  const o = isObj(root.graph) ? { ...root, ...root.graph } : isObj(root.snapshot) ? { ...root, ...root.snapshot } : root;
  const rawStatus = str(o.status) ?? "ready";
  const subs = list(pick(o, "subsystems", "communities"));
  return {
    status: (STATUSES as string[]).includes(rawStatus) ? (rawStatus as GraphStatus) : "ready",
    error: str(pick(o, "error", "errorMessage")),
    nodeCount: num(pick(o, "nodeCount", "nodes_count", "nodes")) ?? 0,
    edgeCount: num(pick(o, "edgeCount", "linkCount", "edges")) ?? 0,
    fileCount: num(pick(o, "fileCount", "sourceFileCount", "files")),
    graphifyVersion: str(pick(o, "graphifyVersion", "graphify_version")),
    commitSha: str(pick(o, "commitSha", "commit", "sha")),
    uploadedAt: str(pick(o, "uploadedAt", "createdAt", "processedAt")),
    hasSource: typeof o.hasSource === "boolean" ? o.hasSource : null,
    topHubs: list(pick(o, "topHubs", "hubs", "topNodes")).map(toNode),
    subsystems: subs.map((s, i) => {
      const so = isObj(s) ? s : {};
      const id = str(pick(so, "id", "community")) ?? String(i);
      const nodes = list(pick(so, "nodes", "topNodes", "hubs")).map(toNode);
      return {
        id,
        label: subsystemLabel(id, str(pick(so, "label", "name")), nodes[0]?.label),
        size: num(pick(so, "size", "nodeCount", "count")) ?? 0,
        nodes,
      };
    }),
    canManage: typeof o.canManage === "boolean" ? o.canManage : typeof o.canDelete === "boolean" ? o.canDelete : null,
    mine: o.mine !== false,
    shared: o.shared === true,
    ownerName: str(o.ownerName),
    graphs: list(o.graphs).flatMap((g) => {
      const ownerId = isObj(g) ? str(g.ownerId) : null;
      return isObj(g) && ownerId
        ? [{ ownerId, ownerName: str(g.ownerName) ?? "Üye", mine: g.mine === true, shared: g.shared === true }]
        : [];
    }),
  };
}

function toNeighbor(v: unknown): Neighbor {
  const o = isObj(v) ? v : {};
  const c = (str(o.confidence) ?? "EXTRACTED").toUpperCase();
  const dir = str(o.direction);
  return {
    direction: dir === "in" || dir === "incoming" ? "in" : "out",
    relation: str(pick(o, "relation", "type")) ?? "ilişkili",
    confidence: (CONFIDENCES as string[]).includes(c) ? (c as Confidence) : "AMBIGUOUS",
    confidenceScore: num(pick(o, "confidenceScore", "confidence_score")),
    node: toNode(isObj(o.node) ? o.node : o),
  };
}

function toDetail(v: unknown): NodeDetail {
  const o = isObj(v) ? v : {};
  const neighbors = list(pick(o, "neighbors", "edges", "connections")).map(toNeighbor);
  return {
    node: toNode(isObj(o.node) ? o.node : o),
    neighbors,
    neighborTotal: num(pick(o, "neighborTotal", "neighborCount", "degree")),
    memories: list(pick(o, "memories", "linkedMemories")).map((m) => {
      const mo = isObj(m) ? m : {};
      return {
        id: str(pick(mo, "id", "memoryId")) ?? "",
        title: str(mo.title),
        kind: str(mo.kind),
        snippet: str(pick(mo, "snippet", "content")),
        occurredAt: str(pick(mo, "occurredAt", "createdAt")),
      };
    }),
  };
}

function toCodeFile(v: unknown, path: string, from: number): CodeFile {
  const o = isObj(v) ? v : {};
  let lines: string[];
  if (Array.isArray(o.lines)) {
    // `["metin", …]` ya da `[{ n, text }, …]`
    lines = o.lines.map((l) => (typeof l === "string" ? l : isObj(l) ? (str(pick(l, "text", "content")) ?? "") : ""));
  } else {
    const content = typeof o.content === "string" ? o.content : typeof o.text === "string" ? o.text : "";
    lines = content.split(/\r?\n/);
    if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  }
  return {
    path: str(o.path) ?? path,
    from: num(pick(o, "from", "startLine")) ?? from,
    lines,
    totalLines: num(pick(o, "totalLines", "lineCount")),
    commitSha: str(pick(o, "commitSha", "commit")),
  };
}

function toHit(v: unknown): CodeHit {
  const o = isObj(v) ? v : {};
  const strs = (x: unknown) => (Array.isArray(x) ? x.map((s) => (typeof s === "string" ? s : "")) : []);
  return {
    path: str(pick(o, "path", "file")) ?? "",
    line: num(pick(o, "line", "lineNumber")) ?? 0,
    text: typeof o.text === "string" ? o.text : typeof o.preview === "string" ? o.preview : (str(o.snippet) ?? ""),
    before: strs(o.before),
    after: strs(o.after),
  };
}

/* ---------- Çağrılar ---------- */

const enc = encodeURIComponent;
const base = (projectId: string) => `/v1/projects/${enc(projectId)}`;

function qs(params: Record<string, string | number | undefined>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** Liste uçları için üst sınır: büyük grafiklerde asla tamamı istenmez. */
export const SEARCH_LIMIT = 25;

export const graphApi = {
  /** Grafik yoksa `null` döner (404). */
  async summary({ projectId, owner }: GraphRef, signal?: AbortSignal): Promise<GraphSummary | null> {
    try {
      return toSummary(await request<unknown>("GET", `${base(projectId)}/graph${qs({ owner })}`, { signal }));
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  },
  async search({ projectId, owner }: GraphRef, q: string, signal?: AbortSignal, limit = SEARCH_LIMIT): Promise<GraphNode[]> {
    const r = await request<unknown>("GET", `${base(projectId)}/graph/search${qs({ q, limit, owner })}`, { signal });
    return list(r, "nodes").map(toNode).slice(0, limit);
  },
  map: ({ projectId, owner }: GraphRef, opts: { limit: number; community?: string }, signal?: AbortSignal) =>
    request<{ nodes: unknown[]; edges: [number, number][]; total: number }>(
      "GET",
      `${base(projectId)}/graph/map${qs({ ...opts, owner })}`,
      { signal },
    ).then((r): GraphMapData => ({ ...r, nodes: r.nodes.map(toNode) })),
  async node({ projectId, owner }: GraphRef, nodeId: string, signal?: AbortSignal): Promise<NodeDetail> {
    return toDetail(await request<unknown>("GET", `${base(projectId)}/graph/nodes/${enc(nodeId)}${qs({ owner })}`, { signal }));
  },
  async codeFile({ projectId, owner }: GraphRef, path: string, from: number, to: number, signal?: AbortSignal): Promise<CodeFile> {
    const r = await request<unknown>("GET", `${base(projectId)}/code/file${qs({ path, from, to, owner })}`, { signal });
    return toCodeFile(r, path, from);
  },
  async codeSearch({ projectId, owner }: GraphRef, q: string, signal?: AbortSignal, limit = 50): Promise<CodeHit[]> {
    const r = await request<unknown>("GET", `${base(projectId)}/code/search${qs({ q, limit, owner })}`, { signal });
    return list(r, "hits", "matches").map(toHit).slice(0, limit);
  },
  /** Kendi grafiğini organizasyon üyelerine açar / yalnız kendine kapatır. */
  setShared: (projectId: string, shared: boolean) =>
    request<{ shared: boolean }>("PATCH", `${base(projectId)}/graph`, { body: { shared } }),
  /** Yalnız kullanıcının kendi grafiğini siler. */
  deleteGraph: (projectId: string) => request<void>("DELETE", `${base(projectId)}/graph`),
};

/* ---------- Etiketler ---------- */

export const STATUS_TEXT: Record<GraphStatus, string> = {
  pending: "Sırada",
  processing: "İşleniyor",
  ready: "Hazır",
  failed: "Başarısız",
};

export const CONFIDENCE_TEXT: Record<Confidence, { label: string; hint: string }> = {
  EXTRACTED: { label: "Kesin", hint: "Koddan doğrudan çıkarıldı" },
  INFERRED: { label: "Çıkarım", hint: "graphify tarafından tahmin edildi" },
  AMBIGUOUS: { label: "Belirsiz", hint: "Birden fazla adaya uyuyor; doğrulayın" },
};

export const nodeLocation = (n: Pick<GraphNode, "file" | "line">) =>
  n.file ? (n.line ? `${n.file}:${n.line}` : n.file) : null;
