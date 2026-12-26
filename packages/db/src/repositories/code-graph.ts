import type { AccessContext } from "@mindcore/core";
import type { Db } from "../pool.ts";
import { VISIBLE, visibilityParams } from "./memories.ts";

/* ------------------------------------------------------------------ türler */

export type SnapshotStatus = "pending" | "processing" | "ready" | "failed";

export interface CodeSnapshot {
  id: string;
  projectId: string;
  status: SnapshotStatus;
  error: string | null;
  graphifyVersion: string | null;
  schemaVersion: number | null;
  commitSha: string | null;
  hasGraph: boolean;
  hasSource: boolean;
  nodeCount: number;
  edgeCount: number;
  fileCount: number;
  communityCount: number;
  stats: Record<string, unknown>;
  summary: Record<string, unknown>;
  createdBy: string;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}

const mapSnapshot = (r: any): CodeSnapshot => ({
  id: r.id,
  projectId: r.project_id,
  status: r.status,
  error: r.error,
  graphifyVersion: r.graphify_version,
  schemaVersion: r.schema_version,
  commitSha: r.commit_sha,
  hasGraph: r.has_graph,
  hasSource: r.has_source,
  nodeCount: r.node_count,
  edgeCount: r.edge_count,
  fileCount: r.file_count,
  communityCount: r.community_count,
  stats: r.stats ?? {},
  summary: r.summary ?? {},
  createdBy: r.created_by,
  createdAt: r.created_at,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
});

export interface CodeNode {
  idx: number;
  nodeId: string;
  label: string;
  kind: string | null;
  sourceFile: string | null;
  line: number | null;
  community: number | null;
  nodeKey: string | null;
  inDegree: number;
  outDegree: number;
  degree: number;
}

const NODE_COLS = "n.idx, n.node_id, n.label, n.kind, n.source_file, n.line, n.community, n.node_key, n.in_degree, n.out_degree, n.degree";

export const mapNode = (r: any): CodeNode => ({
  idx: r.idx,
  nodeId: r.node_id,
  label: r.label,
  kind: r.kind,
  sourceFile: r.source_file,
  line: r.line,
  community: r.community,
  nodeKey: r.node_key,
  inDegree: r.in_degree,
  outDegree: r.out_degree,
  degree: r.degree,
});

export interface CodeEdge {
  src: number;
  dst: number;
  relation: string;
  confidence: string | null;
  confidenceScore: number | null;
  sourceFile: string | null;
  line: number | null;
}

const mapEdge = (r: any): CodeEdge => ({
  src: r.src,
  dst: r.dst,
  relation: r.relation,
  confidence: r.confidence,
  confidenceScore: r.confidence_score === null ? null : Number(r.confidence_score),
  sourceFile: r.source_file,
  line: r.line,
});

/* --------------------------------------------------------- yükleme adresleri */

export interface CodeGraphUpload {
  id: string;
  projectId: string;
  userId: string;
  createdAt: Date;
  expiresAt: Date;
  graphSize: number | null;
  sourceSize: number | null;
  commitSha: string | null;
  usedAt: Date | null;
  snapshotId: string | null;
}

const mapUpload = (r: any): CodeGraphUpload => ({
  id: r.id,
  projectId: r.project_id,
  userId: r.user_id,
  createdAt: r.created_at,
  expiresAt: r.expires_at,
  graphSize: r.graph_size === null ? null : Number(r.graph_size),
  sourceSize: r.source_size === null ? null : Number(r.source_size),
  commitSha: r.commit_sha,
  usedAt: r.used_at,
  snapshotId: r.snapshot_id,
});

export async function createGraphUpload(
  db: Db,
  input: { tokenHash: string; projectId: string; userId: string; ttlMs: number },
): Promise<CodeGraphUpload> {
  const { rows } = await db.query(
    `INSERT INTO code_graph_uploads(token_hash, project_id, user_id, expires_at)
     VALUES ($1, $2, $3, now() + ($4::double precision * interval '1 millisecond')) RETURNING *`,
    [input.tokenHash, input.projectId, input.userId, input.ttlMs],
  );
  return mapUpload(rows[0]);
}

export async function findGraphUpload(db: Db, tokenHash: string): Promise<CodeGraphUpload | null> {
  const { rows } = await db.query("SELECT * FROM code_graph_uploads WHERE token_hash = $1", [tokenHash]);
  return rows[0] ? mapUpload(rows[0]) : null;
}

export async function setGraphUploadPart(
  db: Db,
  id: string,
  part: "graph" | "source",
  size: number,
  commitSha?: string | null,
): Promise<void> {
  const col = part === "graph" ? "graph_size" : "source_size";
  await db.query(
    `UPDATE code_graph_uploads SET ${col} = $2, commit_sha = coalesce($3, commit_sha) WHERE id = $1`,
    [id, size, commitSha ?? null],
  );
}

/** Adresi tek seferlik tüketir: yalnızca kullanılmamış ve süresi dolmamışsa true. */
export async function consumeGraphUpload(db: Db, id: string): Promise<boolean> {
  const { rowCount } = await db.query(
    "UPDATE code_graph_uploads SET used_at = now() WHERE id = $1 AND used_at IS NULL AND expires_at > now()",
    [id],
  );
  return (rowCount ?? 0) > 0;
}

export async function attachUploadSnapshot(db: Db, id: string, snapshotId: string): Promise<void> {
  await db.query("UPDATE code_graph_uploads SET snapshot_id = $2 WHERE id = $1", [id, snapshotId]);
}

/** Süresi bir günden fazla geçmiş adresleri siler; geçici dosyaları temizlemek için id'leri döndürür. */
export async function purgeOldGraphUploads(db: Db): Promise<string[]> {
  const { rows } = await db.query(
    "DELETE FROM code_graph_uploads WHERE expires_at < now() - interval '1 day' RETURNING id",
  );
  return rows.map((r) => r.id);
}

/* ------------------------------------------------------------- snapshot'lar */

export async function getSnapshot(db: Db, id: string): Promise<CodeSnapshot | null> {
  const { rows } = await db.query("SELECT * FROM code_graph_snapshots WHERE id = $1", [id]);
  return rows[0] ? mapSnapshot(rows[0]) : null;
}

/** Bir kişinin projedeki hazır grafiği; `shared` ise organizasyonun tüm üyeleri görür. */
export interface ActiveGraph extends CodeSnapshot {
  ownerName: string;
  shared: boolean;
}

/**
 * Kullanıcının görebildiği hazır grafikler: kendi grafiği (varsa hep ilk sırada) ve üyelere
 * açılmış olanlar (en yeni önce). Sahibi organizasyondan ayrılmışsa paylaşımı geçersizdir.
 * Projeye erişim denetimi çağırandadır.
 */
export async function listVisibleGraphs(db: Db, projectId: string, userId: string): Promise<ActiveGraph[]> {
  const { rows } = await db.query(
    `SELECT s.*, a.shared, u.display_name AS owner_name
     FROM code_graph_active a
     JOIN code_graph_snapshots s ON s.id = a.snapshot_id
     JOIN projects p ON p.id = a.project_id
     JOIN users u ON u.id = a.user_id
     WHERE a.project_id = $1 AND s.status = 'ready'
       AND (a.user_id = $2 OR (a.shared AND EXISTS (
             SELECT 1 FROM org_members m WHERE m.org_id = p.org_id AND m.user_id = a.user_id)))
     ORDER BY (a.user_id = $2) DESC, a.activated_at DESC, a.user_id`,
    [projectId, userId],
  );
  return rows.map((r) => ({ ...mapSnapshot(r), ownerName: r.owner_name, shared: r.shared }));
}

/** Projedeki tüm hazır grafiklerin kimlikleri (yalnız arka plan bağlama işi; kullanıcıya gösterilmez). */
export async function listActiveSnapshotIds(db: Db, projectId: string): Promise<string[]> {
  const { rows } = await db.query("SELECT snapshot_id FROM code_graph_active WHERE project_id = $1", [projectId]);
  return rows.map((r) => r.snapshot_id);
}

/** Kullanıcının kendi hazır grafiğini üyelere açar/kapatır; grafiği yoksa false. */
export async function setGraphShared(db: Db, projectId: string, userId: string, shared: boolean): Promise<boolean> {
  const { rowCount } = await db.query(
    "UPDATE code_graph_active SET shared = $3 WHERE project_id = $1 AND user_id = $2",
    [projectId, userId, shared],
  );
  return (rowCount ?? 0) > 0;
}

/** Kullanıcının aktif olmayan en yeni snapshot'ı (işleniyor ya da başarısız). */
export async function getLatestPendingSnapshot(db: Db, projectId: string, userId: string): Promise<CodeSnapshot | null> {
  const { rows } = await db.query(
    `SELECT s.* FROM code_graph_snapshots s
     WHERE s.project_id = $1 AND s.created_by = $2 AND NOT EXISTS (SELECT 1 FROM code_graph_active a WHERE a.snapshot_id = s.id)
     ORDER BY s.created_at DESC LIMIT 1`,
    [projectId, userId],
  );
  return rows[0] ? mapSnapshot(rows[0]) : null;
}

/**
 * Yeni snapshot açar. Projede kişi başına en fazla 2 snapshot: kişinin aktif olmayanları (eski
 * başarısızlar vb.) önce silinir. İşlenmekte olan yüklemesi varsa null döner (çağıran 409 verir).
 */
export async function createSnapshot(
  db: Db,
  input: { projectId: string; createdBy: string; hasGraph: boolean; hasSource: boolean; commitSha: string | null },
): Promise<CodeSnapshot | null> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    // Aynı projede eşzamanlı iki complete yarışmasın.
    await client.query("SELECT 1 FROM projects WHERE id = $1 FOR UPDATE", [input.projectId]);
    const busy = await client.query(
      `SELECT 1 FROM code_graph_snapshots WHERE project_id = $1 AND created_by = $2 AND status IN ('pending','processing')
       AND created_at > now() - interval '2 hours'`,
      [input.projectId, input.createdBy],
    );
    if (busy.rows.length > 0) {
      await client.query("ROLLBACK");
      return null;
    }
    await client.query(
      `DELETE FROM code_graph_snapshots s WHERE s.project_id = $1 AND s.created_by = $2
       AND NOT EXISTS (SELECT 1 FROM code_graph_active a WHERE a.snapshot_id = s.id)`,
      [input.projectId, input.createdBy],
    );
    const { rows } = await client.query(
      `INSERT INTO code_graph_snapshots(project_id, created_by, has_graph, has_source, commit_sha)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [input.projectId, input.createdBy, input.hasGraph, input.hasSource, input.commitSha],
    );
    await client.query("COMMIT");
    return mapSnapshot(rows[0]);
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function updateSnapshot(
  db: Db,
  id: string,
  patch: Partial<{
    status: SnapshotStatus;
    error: string | null;
    graphifyVersion: string | null;
    schemaVersion: number | null;
    commitSha: string | null;
    nodeCount: number;
    edgeCount: number;
    fileCount: number;
    communityCount: number;
    stats: Record<string, unknown>;
    summary: Record<string, unknown>;
    started: boolean;
    finished: boolean;
  }>,
): Promise<void> {
  const cols: Record<string, string> = {
    status: "status",
    error: "error",
    graphifyVersion: "graphify_version",
    schemaVersion: "schema_version",
    commitSha: "commit_sha",
    nodeCount: "node_count",
    edgeCount: "edge_count",
    fileCount: "file_count",
    communityCount: "community_count",
    stats: "stats",
    summary: "summary",
  };
  const sets: string[] = [];
  const params: unknown[] = [id];
  for (const [k, v] of Object.entries(patch)) {
    if (k === "started") sets.push("started_at = now()");
    else if (k === "finished") sets.push("finished_at = now()");
    else if (cols[k]) {
      params.push(k === "stats" || k === "summary" ? JSON.stringify(v) : v);
      sets.push(`${cols[k]} = $${params.length}`);
    }
  }
  if (sets.length === 0) return;
  await db.query(`UPDATE code_graph_snapshots SET ${sets.join(", ")} WHERE id = $1`, params);
}

/** Başarısız snapshot'ın verisini siler (satır durum için kalır). */
export async function clearSnapshotData(db: Db, id: string): Promise<void> {
  for (const t of ["code_edges", "code_nodes", "code_communities", "code_files"]) {
    await db.query(`DELETE FROM ${t} WHERE snapshot_id = $1`, [id]);
  }
}

/**
 * Snapshot'ı hazır işaretler ve yükleyenin aktif snapshot'ını atomik olarak değiştirir; önceki
 * aktif snapshot aynı işlemde silinir (verisi CASCADE ile). Paylaşım ayarı korunur.
 */
export async function activateSnapshot(db: Db, projectId: string, userId: string, snapshotId: string): Promise<void> {
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("UPDATE code_graph_snapshots SET status = 'ready', finished_at = now() WHERE id = $1", [snapshotId]);
    const prev = await client.query("SELECT snapshot_id FROM code_graph_active WHERE project_id = $1 AND user_id = $2 FOR UPDATE", [
      projectId,
      userId,
    ]);
    await client.query(
      `INSERT INTO code_graph_active(project_id, user_id, snapshot_id) VALUES ($1, $2, $3)
       ON CONFLICT (project_id, user_id) DO UPDATE SET snapshot_id = EXCLUDED.snapshot_id, activated_at = now()`,
      [projectId, userId, snapshotId],
    );
    const old = prev.rows[0]?.snapshot_id as string | undefined;
    if (old && old !== snapshotId) await client.query("DELETE FROM code_graph_snapshots WHERE id = $1", [old]);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Kullanıcının projedeki grafiğini (paylaşımıyla birlikte) siler; başkalarınınkine dokunmaz. */
export async function deleteOwnGraph(db: Db, projectId: string, userId: string): Promise<number> {
  const { rowCount } = await db.query("DELETE FROM code_graph_snapshots WHERE project_id = $1 AND created_by = $2", [
    projectId,
    userId,
  ]);
  return rowCount ?? 0;
}

/** Sunucu yeniden başladığında yarım kalan işler başarısız sayılır. */
export async function failInterruptedSnapshots(db: Db): Promise<string[]> {
  const { rows } = await db.query(
    `UPDATE code_graph_snapshots SET status = 'failed', error = 'İşlem yarıda kaldı (sunucu yeniden başladı)', finished_at = now()
     WHERE status IN ('pending','processing') RETURNING id`,
  );
  for (const r of rows) await clearSnapshotData(db, r.id);
  return rows.map((r) => r.id);
}

/* ------------------------------------------------------------------ yazma */

export interface NodeBatch {
  idx: number[];
  nodeId: string[];
  label: string[];
  kind: (string | null)[];
  sourceFile: (string | null)[];
  line: (number | null)[];
  community: (number | null)[];
}

export async function insertCodeNodes(db: Db, snapshotId: string, b: NodeBatch): Promise<void> {
  if (b.idx.length === 0) return;
  await db.query(
    `INSERT INTO code_nodes(snapshot_id, idx, node_id, label, kind, source_file, line, community)
     SELECT $1, * FROM unnest($2::int[], $3::text[], $4::text[], $5::text[], $6::text[], $7::int[], $8::int[])
     ON CONFLICT DO NOTHING`,
    [snapshotId, b.idx, b.nodeId, b.label, b.kind, b.sourceFile, b.line, b.community],
  );
}

export interface EdgeBatch {
  src: number[];
  dst: number[];
  relation: string[];
  confidence: (string | null)[];
  confidenceScore: (number | null)[];
  sourceFile: (string | null)[];
  line: (number | null)[];
}

export async function insertCodeEdges(db: Db, snapshotId: string, b: EdgeBatch): Promise<void> {
  if (b.src.length === 0) return;
  await db.query(
    `INSERT INTO code_edges(snapshot_id, src, dst, relation, confidence, confidence_score, source_file, line)
     SELECT $1, * FROM unnest($2::int[], $3::int[], $4::text[], $5::text[], $6::real[], $7::text[], $8::int[])`,
    [snapshotId, b.src, b.dst, b.relation, b.confidence, b.confidenceScore, b.sourceFile, b.line],
  );
}

export interface FileBatch {
  path: string[];
  content: string[];
  sha256: string[];
  size: number[];
  lineCount: number[];
  language: (string | null)[];
}

export async function insertCodeFiles(db: Db, snapshotId: string, b: FileBatch): Promise<void> {
  if (b.path.length === 0) return;
  await db.query(
    `INSERT INTO code_files(snapshot_id, path, content, sha256, size, line_count, language)
     SELECT $1, * FROM unnest($2::text[], $3::text[], $4::text[], $5::int[], $6::int[], $7::text[])
     ON CONFLICT DO NOTHING`,
    [snapshotId, b.path, b.content, b.sha256, b.size, b.lineCount, b.language],
  );
}

/** Tanımsız düğümlere giden bağlantıları siler. */
export async function deleteEdgesForMissing(db: Db, snapshotId: string, idx: number[]): Promise<number> {
  if (idx.length === 0) return 0;
  const { rowCount } = await db.query(
    "DELETE FROM code_edges WHERE snapshot_id = $1 AND (src = ANY($2::int[]) OR dst = ANY($2::int[]))",
    [snapshotId, idx],
  );
  return rowCount ?? 0;
}

/**
 * İngest sonu: mutlak yolların ortak önekini kırpar, node_key ve dereceleri hesaplar,
 * alt sistemleri (topluluk) çıkarır ve özeti döndürür.
 */
export async function finalizeCodeGraph(
  db: Db,
  snapshotId: string,
  opts: { stripPrefix: string | null; communityNames: Map<number, string> },
): Promise<{ edgeCount: number; communityCount: number; summary: Record<string, unknown> }> {
  if (opts.stripPrefix) {
    const len = opts.stripPrefix.length;
    for (const t of ["code_nodes", "code_edges"]) {
      await db.query(
        `UPDATE ${t} SET source_file = substr(source_file, $3::int + 1)
         WHERE snapshot_id = $1 AND left(source_file, $3::int) = $2`,
        [snapshotId, opts.stripPrefix, len],
      );
    }
  }
  await db.query(
    `UPDATE code_nodes SET node_key = CASE
        WHEN source_file IS NULL OR source_file = '' THEN NULL
        WHEN label = regexp_replace(source_file, '^.*/', '') THEN source_file
        ELSE source_file || '#' || label END
     WHERE snapshot_id = $1`,
    [snapshotId],
  );
  await db.query(
    `UPDATE code_nodes n SET out_degree = x.c FROM
       (SELECT src AS i, count(*)::int AS c FROM code_edges WHERE snapshot_id = $1 GROUP BY src) x
     WHERE n.snapshot_id = $1 AND n.idx = x.i`,
    [snapshotId],
  );
  await db.query(
    `UPDATE code_nodes n SET in_degree = x.c FROM
       (SELECT dst AS i, count(*)::int AS c FROM code_edges WHERE snapshot_id = $1 GROUP BY dst) x
     WHERE n.snapshot_id = $1 AND n.idx = x.i`,
    [snapshotId],
  );
  await db.query("UPDATE code_nodes SET degree = in_degree + out_degree WHERE snapshot_id = $1", [snapshotId]);

  await db.query(
    `INSERT INTO code_communities(snapshot_id, community, size, top_nodes)
     SELECT $1, community, count(*)::int,
            coalesce(jsonb_agg(jsonb_build_object('nodeId', node_id, 'label', label, 'degree', degree)
                     ORDER BY degree DESC) FILTER (WHERE rn <= 5), '[]')
     FROM (SELECT community, node_id, label, degree,
                  row_number() OVER (PARTITION BY community ORDER BY degree DESC, idx) AS rn
           FROM code_nodes WHERE snapshot_id = $1 AND community IS NOT NULL) c
     GROUP BY community`,
    [snapshotId],
  );
  if (opts.communityNames.size > 0) {
    const ids = [...opts.communityNames.keys()];
    await db.query(
      `UPDATE code_communities c SET name = x.name
       FROM unnest($2::int[], $3::text[]) AS x(id, name)
       WHERE c.snapshot_id = $1 AND c.community = x.id`,
      [snapshotId, ids, ids.map((i) => opts.communityNames.get(i)!)],
    );
  }
  // İsmi olmayan alt sistem: en bağlantılı üyesinin adı.
  await db.query(
    `UPDATE code_communities SET name = top_nodes->0->>'label' WHERE snapshot_id = $1 AND name IS NULL`,
    [snapshotId],
  );

  const [edges, communities, hubs, topCommunities, relations, confidence, files] = await Promise.all([
    db.query("SELECT count(*)::int AS n FROM code_edges WHERE snapshot_id = $1", [snapshotId]),
    db.query("SELECT count(*)::int AS n FROM code_communities WHERE snapshot_id = $1", [snapshotId]),
    db.query(
      `SELECT node_id, label, kind, source_file, line, degree, community FROM code_nodes
       WHERE snapshot_id = $1 AND node_key LIKE '%#%' ORDER BY degree DESC, idx LIMIT 15`,
      [snapshotId],
    ),
    db.query(
      `SELECT community, name, size, top_nodes FROM code_communities WHERE snapshot_id = $1
       ORDER BY size DESC, community LIMIT 15`,
      [snapshotId],
    ),
    db.query(
      `SELECT relation, count(*)::int AS n FROM code_edges WHERE snapshot_id = $1 GROUP BY relation ORDER BY n DESC LIMIT 20`,
      [snapshotId],
    ),
    db.query(
      `SELECT coalesce(confidence, 'UNKNOWN') AS c, count(*)::int AS n FROM code_edges WHERE snapshot_id = $1 GROUP BY 1`,
      [snapshotId],
    ),
    db.query(
      `SELECT count(DISTINCT source_file)::int AS n FROM code_nodes WHERE snapshot_id = $1 AND source_file IS NOT NULL`,
      [snapshotId],
    ),
  ]);
  const summary = {
    hubs: hubs.rows.map((r) => ({
      nodeId: r.node_id,
      label: r.label,
      kind: r.kind,
      file: r.source_file,
      line: r.line,
      degree: r.degree,
      community: r.community,
    })),
    communities: topCommunities.rows.map((r) => ({ id: r.community, name: r.name, size: r.size, top: r.top_nodes })),
    relations: Object.fromEntries(relations.rows.map((r) => [r.relation, r.n])),
    confidence: Object.fromEntries(confidence.rows.map((r) => [r.c, r.n])),
    graphFiles: files.rows[0].n,
  };
  return { edgeCount: edges.rows[0].n, communityCount: communities.rows[0].n, summary };
}

/* ------------------------------------------------------------------ okuma */

export async function searchCodeNodes(
  db: Db,
  snapshotId: string,
  q: { exact: string; patterns: string[]; limit: number; kind?: string },
): Promise<Array<CodeNode & { score: number }>> {
  // Her desen için ayrı ILIKE (trigram GIN indeksi tek tek kullanılabilsin).
  const params: unknown[] = [snapshotId, q.exact.toLowerCase(), q.limit];
  const conds: string[] = ["lower(n.label) = $2"];
  const scoreParts: string[] = [];
  for (const p of q.patterns.slice(0, 8)) {
    params.push(p);
    const i = params.length;
    conds.push(`n.label ILIKE $${i}`, `n.source_file ILIKE $${i}`);
    scoreParts.push(`(CASE WHEN n.label ILIKE $${i} THEN 10 ELSE 0 END)`, `(CASE WHEN n.source_file ILIKE $${i} THEN 3 ELSE 0 END)`);
  }
  let kindCond = "";
  if (q.kind) {
    params.push(q.kind);
    kindCond = `AND n.kind = $${params.length}`;
  }
  const score = [
    "(CASE WHEN lower(n.label) = $2 THEN 100 WHEN lower(n.label) LIKE $2 || '%' THEN 30 ELSE 0 END)",
    ...scoreParts,
    "ln(1 + n.degree)",
  ].join(" + ");
  const { rows } = await db.query(
    `SELECT ${NODE_COLS}, (${score})::float8 AS score FROM code_nodes n
     WHERE n.snapshot_id = $1 AND (${conds.join(" OR ")}) ${kindCond}
     ORDER BY score DESC, n.degree DESC, n.idx LIMIT $3`,
    params,
  );
  return rows.map((r) => ({ ...mapNode(r), score: Number(r.score) }));
}

/** Kimlik, node_key, "yol#etiket", etiket (büyük/küçük harf duyarsız) ya da dosya yoluyla düğüm adayları. */
export async function findCodeNodes(db: Db, snapshotId: string, ref: string, limit = 10): Promise<CodeNode[]> {
  const byId = await db.query(
    `SELECT ${NODE_COLS} FROM code_nodes n WHERE n.snapshot_id = $1 AND (n.node_id = $2 OR n.node_key = $2) LIMIT 1`,
    [snapshotId, ref],
  );
  if (byId.rows[0]) return [mapNode(byId.rows[0])];
  const hash = ref.lastIndexOf("#");
  if (hash > 0) {
    const file = ref.slice(0, hash);
    const label = ref.slice(hash + 1);
    const { rows } = await db.query(
      `SELECT ${NODE_COLS} FROM code_nodes n WHERE n.snapshot_id = $1 AND lower(n.label) IN (lower($2), lower($2) || '()')
       AND (n.source_file = $3 OR n.source_file LIKE '%/' || $3) ORDER BY n.degree DESC LIMIT $4`,
      [snapshotId, label, file, limit],
    );
    if (rows.length > 0) return rows.map(mapNode);
  }
  const byLabel = await db.query(
    `SELECT ${NODE_COLS} FROM code_nodes n WHERE n.snapshot_id = $1 AND lower(n.label) IN (lower($2), lower($2) || '()')
     ORDER BY n.degree DESC, n.idx LIMIT $3`,
    [snapshotId, ref, limit],
  );
  if (byLabel.rows.length > 0) return byLabel.rows.map(mapNode);
  // Dosya yolu (tam ya da sonek): dosya düğümü
  const byFile = await db.query(
    `SELECT ${NODE_COLS} FROM code_nodes n WHERE n.snapshot_id = $1 AND n.node_key NOT LIKE '%#%'
     AND (n.source_file = $2 OR n.source_file LIKE '%/' || $2) ORDER BY length(n.source_file), n.idx LIMIT $3`,
    [snapshotId, ref.replace(/\\/g, "/").replace(/^\.\//, ""), limit],
  );
  return byFile.rows.map(mapNode);
}

export async function getCodeNodesByIdx(db: Db, snapshotId: string, idx: number[]): Promise<Map<number, CodeNode>> {
  if (idx.length === 0) return new Map();
  const { rows } = await db.query(
    `SELECT ${NODE_COLS} FROM code_nodes n WHERE n.snapshot_id = $1 AND n.idx = ANY($2::int[])`,
    [snapshotId, idx],
  );
  return new Map(rows.map((r) => [r.idx as number, mapNode(r)]));
}

/** Harita: en bağlantılı düğümler (isteğe bağlı tek alt sistem) ve toplam sayı. */
export async function getTopCodeNodes(
  db: Db,
  snapshotId: string,
  opts: { limit: number; community?: number },
): Promise<{ nodes: CodeNode[]; total: number }> {
  const where = "n.snapshot_id = $1 AND ($2::int IS NULL OR n.community = $2)";
  const params = [snapshotId, opts.community ?? null];
  const { rows } = await db.query(
    `SELECT ${NODE_COLS} FROM code_nodes n WHERE ${where} ORDER BY n.degree DESC, n.idx LIMIT $3`,
    [...params, opts.limit],
  );
  const count = await db.query(`SELECT count(*)::int AS n FROM code_nodes n WHERE ${where}`, params);
  return { nodes: rows.map(mapNode), total: count.rows[0].n };
}

/** Yalnızca iki ucu da verilen kümede olan bağlantılar; yön ve tekrarlar birleştirilir. */
export async function getEdgesAmong(db: Db, snapshotId: string, idx: number[], limit: number): Promise<[number, number][]> {
  if (idx.length < 2) return [];
  const { rows } = await db.query(
    `SELECT DISTINCT least(src, dst) AS a, greatest(src, dst) AS b FROM code_edges
      WHERE snapshot_id = $1 AND src = ANY($2::int[]) AND dst = ANY($2::int[]) AND src <> dst
      ORDER BY a, b LIMIT $3`,
    [snapshotId, idx, limit],
  );
  return rows.map((r) => [r.a, r.b]);
}

export async function getNodesInFile(db: Db, snapshotId: string, file: string, limit = 500): Promise<CodeNode[]> {
  const { rows } = await db.query(
    `SELECT ${NODE_COLS} FROM code_nodes n WHERE n.snapshot_id = $1 AND n.source_file = $2 ORDER BY n.line NULLS FIRST, n.idx LIMIT $3`,
    [snapshotId, file, limit],
  );
  return rows.map(mapNode);
}

/** Düğümlerin bağlantıları. direction: out (src=), in (dst=), both. */
export async function getCodeEdges(
  db: Db,
  snapshotId: string,
  idx: number[],
  direction: "out" | "in" | "both",
  opts: { limit: number; relations?: string[]; excludeRelations?: string[] },
): Promise<CodeEdge[]> {
  if (idx.length === 0) return [];
  const where =
    direction === "out" ? "src = ANY($2::int[])" : direction === "in" ? "dst = ANY($2::int[])" : "(src = ANY($2::int[]) OR dst = ANY($2::int[]))";
  const params: unknown[] = [snapshotId, idx, opts.limit];
  let rel = "";
  if (opts.relations?.length) {
    params.push(opts.relations);
    rel += ` AND relation = ANY($${params.length}::text[])`;
  }
  if (opts.excludeRelations?.length) {
    params.push(opts.excludeRelations);
    rel += ` AND relation <> ALL($${params.length}::text[])`;
  }
  const { rows } = await db.query(
    `SELECT src, dst, relation, confidence, confidence_score, source_file, line FROM code_edges
     WHERE snapshot_id = $1 AND ${where}${rel}
     ORDER BY coalesce(confidence_score, 0) DESC LIMIT $3`,
    params,
  );
  return rows.map(mapEdge);
}

export async function getCommunity(
  db: Db,
  snapshotId: string,
  community: number,
): Promise<{ id: number; name: string | null; size: number } | null> {
  const { rows } = await db.query(
    "SELECT community, name, size FROM code_communities WHERE snapshot_id = $1 AND community = $2",
    [snapshotId, community],
  );
  return rows[0] ? { id: rows[0].community, name: rows[0].name, size: rows[0].size } : null;
}

export interface CodeFile {
  path: string;
  content: string;
  lineCount: number;
  language: string | null;
  size: number;
}

/** Tam yol, yoksa tekil sonek eşleşmesi (adaylar birden çoksa candidates). */
export async function findCodeFile(
  db: Db,
  snapshotId: string,
  path: string,
): Promise<{ file: CodeFile | null; candidates: string[] }> {
  const p = path.replace(/\\/g, "/").replace(/^\.?\/+/, "");
  const exact = await db.query(
    "SELECT path, content, line_count, language, size FROM code_files WHERE snapshot_id = $1 AND path = $2",
    [snapshotId, p],
  );
  const map = (r: any): CodeFile => ({ path: r.path, content: r.content, lineCount: r.line_count, language: r.language, size: r.size });
  if (exact.rows[0]) return { file: map(exact.rows[0]), candidates: [] };
  const like = await db.query(
    `SELECT path FROM code_files WHERE snapshot_id = $1 AND (lower(path) = lower($2) OR lower(path) LIKE '%/' || lower($2))
     ORDER BY length(path), path LIMIT 10`,
    [snapshotId, p],
  );
  if (like.rows.length === 1) {
    const one = await db.query(
      "SELECT path, content, line_count, language, size FROM code_files WHERE snapshot_id = $1 AND path = $2",
      [snapshotId, like.rows[0].path],
    );
    return { file: map(one.rows[0]), candidates: [] };
  }
  return { file: null, candidates: like.rows.map((r) => r.path) };
}

export interface GrepHit {
  path: string;
  line: number;
  text: string;
  before: string | null;
  after: string | null;
}

/**
 * Kodda satır araması. pattern: ILIKE deseni (literal) ya da POSIX regex. Önce dosya düzeyinde
 * eşleşen dosyalar (trigram indeksli), sonra satırlar. statement_timeout ile sınırlıdır.
 */
export async function grepCode(
  db: Db,
  snapshotId: string,
  q: { pattern: string; regex: boolean; caseSensitive: boolean; pathPrefix?: string; limit: number; timeoutMs?: number },
): Promise<GrepHit[]> {
  const op = q.regex ? (q.caseSensitive ? "~" : "~*") : q.caseSensitive ? "LIKE" : "ILIKE";
  const client = await db.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query(`SET LOCAL statement_timeout = ${Math.max(100, Math.floor(q.timeoutMs ?? 5000))}`);
    const { rows } = await client.query(
      `SELECT path, n, line, prev, next FROM (
         SELECT f.path, l.n::int AS n, l.line,
                lag(l.line) OVER w AS prev, lead(l.line) OVER w AS next
         FROM (SELECT path, content FROM code_files
               WHERE snapshot_id = $1 AND content ${op} $2
                 AND ($4::text IS NULL OR path LIKE $4 || '%')
               ORDER BY path LIMIT 200) f,
              LATERAL string_to_table(f.content, E'\\n') WITH ORDINALITY AS l(line, n)
         WINDOW w AS (PARTITION BY f.path ORDER BY l.n)
       ) x WHERE line ${op} $2 ORDER BY path, n LIMIT $3`,
      [snapshotId, q.pattern, q.limit, q.pathPrefix ?? null],
    );
    await client.query("COMMIT");
    return rows.map((r) => ({ path: r.path, line: r.n, text: r.line, before: r.prev, after: r.next }));
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/* ------------------------------------------------------- hafıza bağlantıları */

/** Bağlama için: dosya yolları ve sembol adı → node_key (sembol başına en fazla 3 düğüm). */
export async function loadLinkIndex(
  db: Db,
  snapshotId: string,
): Promise<{ files: string[]; symbols: Map<string, string[]> }> {
  const files = await db.query(
    `SELECT DISTINCT source_file AS p FROM code_nodes WHERE snapshot_id = $1 AND source_file IS NOT NULL AND source_file <> ''
     UNION SELECT path FROM code_files WHERE snapshot_id = $1`,
    [snapshotId],
  );
  const syms = await db.query(
    `SELECT name AS label, array_agg(node_key ORDER BY degree DESC) AS keys
     FROM (SELECT regexp_replace(label, '\(\)$', '') AS name, node_key, degree FROM code_nodes
           WHERE snapshot_id = $1 AND node_key LIKE '%#%') n
     WHERE length(name) >= 4 AND length(name) <= 80 AND name ~ '^[A-Za-z_][A-Za-z0-9_]*$'
     GROUP BY name HAVING count(*) <= 3`,
    [snapshotId],
  );
  return { files: files.rows.map((r) => r.p), symbols: new Map(syms.rows.map((r) => [r.label, r.keys])) };
}

export async function listProjectMemoriesForLinking(
  db: Db,
  projectId: string,
  opts: { ids?: string[]; afterId?: string; limit: number },
): Promise<Array<{ id: string; title: string | null; content: string; filePath: string | null }>> {
  const { rows } = await db.query(
    `SELECT id, title, left(content, 20000) AS content, file_path FROM memories
     WHERE project_id = $1 AND deleted_at IS NULL AND kind <> 'message'
       AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
       AND ($3::uuid IS NULL OR id > $3)
     ORDER BY id LIMIT $4`,
    [projectId, opts.ids ?? null, opts.afterId ?? null, opts.limit],
  );
  return rows.map((r) => ({ id: r.id, title: r.title, content: r.content, filePath: r.file_path }));
}

export async function insertMemoryCodeLinks(
  db: Db,
  projectId: string,
  links: Array<{ memoryId: string; nodeKey: string; kind: "file_path" | "path_mention" | "symbol" }>,
): Promise<number> {
  if (links.length === 0) return 0;
  const { rowCount } = await db.query(
    `INSERT INTO memory_code_links(memory_id, project_id, node_key, kind)
     SELECT m, $1, k, t FROM unnest($2::uuid[], $3::text[], $4::text[]) AS x(m, k, t)
     WHERE EXISTS (SELECT 1 FROM memories WHERE id = x.m)
     ON CONFLICT DO NOTHING`,
    [projectId, links.map((l) => l.memoryId), links.map((l) => l.nodeKey), links.map((l) => l.kind)],
  );
  return rowCount ?? 0;
}

export interface LinkedMemory {
  id: string;
  kind: string;
  title: string | null;
  snippet: string;
  filePath: string | null;
  occurredAt: Date;
  nodeKey: string;
  linkKind: string;
}

/** Kullanıcının görebildiği, verilen node_key'lere bağlı hafızalar (en yeni önce). */
export async function linkedMemoriesForKeys(
  db: Db,
  ctx: AccessContext,
  projectId: string,
  keys: string[],
  limit: number,
): Promise<LinkedMemory[]> {
  if (keys.length === 0) return [];
  const { rows } = await db.query(
    `SELECT DISTINCT ON (m.id) m.id, m.kind, m.title, left(m.content, 300) AS snippet, m.file_path, m.occurred_at,
            l.node_key, l.kind AS link_kind
     FROM memory_code_links l JOIN memories m ON m.id = l.memory_id
     WHERE l.project_id = $4 AND l.node_key = ANY($5::text[]) AND ${VISIBLE}
     ORDER BY m.id, l.kind`,
    [...visibilityParams(ctx), projectId, keys],
  );
  return rows
    .map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      snippet: r.snippet,
      filePath: r.file_path,
      occurredAt: r.occurred_at,
      nodeKey: r.node_key,
      linkKind: r.link_kind,
    }))
    .sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime())
    .slice(0, limit);
}
