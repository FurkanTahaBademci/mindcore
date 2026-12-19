/**
 * Grafik durum yanıtını yorumlar. Sunucunun tam biçimi değişebileceğinden hoşgörülüdür:
 * yanıt içinde (en fazla 3 düzey derinlikte, diziler dahil) id'si ya da snapshotId'si yüklenen
 * snapshot olan ve `status` alanı taşıyan nesneyi arar; yoksa en üstteki `status`'a bakar.
 * Snapshot durumları: pending | processing | ready | failed (006_code_graph.sql).
 */

export type GraphState = "ready" | "failed" | "processing" | "unknown";

export interface StatusView {
  state: GraphState;
  error?: string;
  nodes?: number;
  edges?: number;
  files?: number;
  stats?: Record<string, unknown>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

function findSnapshot(v: unknown, id: string, depth: number): Obj | null {
  if (depth < 0) return null;
  if (Array.isArray(v)) {
    for (const item of v) {
      const f = findSnapshot(item, id, depth - 1);
      if (f) return f;
    }
    return null;
  }
  if (!isObj(v)) return null;
  if ((v.id === id || v.snapshotId === id) && typeof v.status === "string") return v;
  for (const child of Object.values(v)) {
    const f = findSnapshot(child, id, depth - 1);
    if (f) return f;
  }
  return null;
}

const num = (o: Obj, ...keys: string[]) => {
  for (const k of keys) if (typeof o[k] === "number") return o[k] as number;
  return undefined;
};

function toState(raw: unknown): GraphState {
  switch (raw) {
    case "ready":
    case "active":
      return "ready";
    case "failed":
    case "error":
      return "failed";
    case "pending":
    case "processing":
    case "uploading":
      return "processing";
    default:
      return "unknown";
  }
}

export function interpretStatus(body: unknown, snapshotId: string | undefined): StatusView {
  if (!isObj(body)) return { state: "unknown" };
  let snap: Obj | null = snapshotId ? findSnapshot(body, snapshotId, 3) : null;
  if (!snap && !snapshotId) {
    snap = typeof body.status === "string" ? body : isObj(body.snapshot) ? body.snapshot : isObj(body.active) ? body.active : null;
  }
  if (!snap) return { state: "processing" };
  const view: StatusView = { state: toState(snap.status) };
  if (typeof snap.error === "string" && snap.error) view.error = snap.error;
  const nodes = num(snap, "nodeCount", "nodes", "node_count");
  const edges = num(snap, "edgeCount", "edges", "edge_count", "linkCount");
  const files = num(snap, "fileCount", "files", "file_count");
  if (nodes !== undefined) view.nodes = nodes;
  if (edges !== undefined) view.edges = edges;
  if (files !== undefined) view.files = files;
  if (isObj(snap.stats)) view.stats = snap.stats;
  return view;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KiB`;
  if (n < 1024 ** 3) return `${(n / 1024 / 1024).toFixed(1)} MiB`;
  return `${(n / 1024 ** 3).toFixed(2)} GiB`;
}
