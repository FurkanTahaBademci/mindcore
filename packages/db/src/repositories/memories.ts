import { extractSearchTerms, toTsQueryText } from "@mindcore/core";
import type { AccessContext, MemoryKind, Scope, SearchTermOptions } from "@mindcore/core";
import type { Db } from "../pool.ts";

export interface Memory {
  id: string;
  orgId: string;
  ownerUserId: string;
  projectId: string | null;
  teamId: string | null;
  sessionId: string | null;
  scope: Scope;
  kind: MemoryKind;
  sourcePlatform: string;
  title: string | null;
  content: string;
  filePath: string | null;
  tags: string[];
  metadata: Record<string, unknown>;
  tokenCount: number;
  occurredAt: Date;
  createdAt: Date;
}

export interface NewMemory {
  orgId: string;
  ownerUserId: string;
  projectId: string | null;
  teamId: string | null;
  sessionId: string | null;
  scope: Scope;
  kind: MemoryKind;
  sourcePlatform: string;
  sourceRef: string | null;
  title: string | null;
  content: string;
  contentHash: string;
  filePath: string | null;
  tags: string[];
  metadata: Record<string, unknown>;
  tokenCount: number;
  occurredAt: Date | null;
}

export const MEMORY_COLUMNS = `m.id, m.org_id, m.owner_user_id, m.project_id, m.team_id, m.session_id, m.scope, m.kind,
  m.source_platform, m.title, m.content, m.file_path, m.tags, m.metadata, m.token_count,
  m.occurred_at, m.created_at`;

export const mapMemory = (r: any): Memory => ({
  id: r.id,
  orgId: r.org_id,
  ownerUserId: r.owner_user_id,
  projectId: r.project_id,
  teamId: r.team_id,
  sessionId: r.session_id,
  scope: r.scope,
  kind: r.kind,
  sourcePlatform: r.source_platform,
  title: r.title,
  content: r.content,
  filePath: r.file_path,
  tags: r.tags,
  metadata: r.metadata,
  tokenCount: r.token_count,
  occurredAt: r.occurred_at,
  createdAt: r.created_at,
});

/**
 * Görünürlük kuralı — çok kullanıcılı yapının tek doğruluk kaynağı.
 * personal: yalnızca sahibi; team: takım üyeleri; org: org üyeleri.
 * Parametreler $1 = userId, $2 = orgIds, $3 = teamIds olarak beklenir.
 */
export const VISIBLE = `m.deleted_at IS NULL AND m.org_id = ANY($2::uuid[]) AND (
    (m.scope = 'personal' AND m.owner_user_id = $1)
 OR (m.scope = 'team' AND m.team_id = ANY($3::uuid[]))
 OR  m.scope = 'org')`;

export function visibilityParams(ctx: AccessContext, orgId?: string): unknown[] {
  const orgIds = orgId ? (ctx.orgs.has(orgId) ? [orgId] : []) : [...ctx.orgs.keys()];
  return [ctx.userId, orgIds, [...ctx.teams.keys()]];
}

export async function upsertSession(
  db: Db,
  s: { orgId: string; userId: string; projectId: string | null; platform: string; externalId: string; title?: string },
): Promise<string> {
  const { rows } = await db.query(
    `INSERT INTO sessions(org_id, user_id, project_id, platform, external_id, title)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (user_id, platform, external_id) DO UPDATE
       SET last_seen_at = now(),
           title = COALESCE(EXCLUDED.title, sessions.title),
           project_id = COALESCE(EXCLUDED.project_id, sessions.project_id)
     RETURNING id`,
    [s.orgId, s.userId, s.projectId, s.platform, s.externalId, s.title ?? null],
  );
  return rows[0].id;
}

/**
 * Toplu ekleme. Sessizce atlananlar: aynı (kullanıcı, platform, sourceRef) ve aynı sahibin aynı
 * projede silinmemiş, içeriği birebir aynı (content_hash) kaydı (mesaj türü hariç; migration 005).
 * ON CONFLICT hedefsizdir: iki benzersizlik kuralından hangisi çakışırsa çakışsın hata değil atlama.
 */
export async function insertMemories(db: Db, items: NewMemory[]): Promise<{ inserted: string[]; skipped: number }> {
  if (items.length === 0) return { inserted: [], skipped: 0 };
  const { rows } = await db.query(
    `INSERT INTO memories(org_id, owner_user_id, project_id, team_id, session_id, scope, kind,
        source_platform, source_ref, title, content, content_hash, file_path, tags, metadata,
        token_count, occurred_at)
     SELECT x.org_id, x.owner_user_id, x.project_id, x.team_id, x.session_id, x.scope, x.kind,
        x.source_platform, x.source_ref, x.title, x.content, x.content_hash, x.file_path,
        x.tags, x.metadata, x.token_count, COALESCE(x.occurred_at, now())
       FROM jsonb_to_recordset($1::jsonb) AS x(
        org_id uuid, owner_user_id uuid, project_id uuid, team_id uuid, session_id uuid,
        scope text, kind text, source_platform text, source_ref text, title text, content text,
        content_hash text, file_path text, tags text[], metadata jsonb, token_count int,
        occurred_at timestamptz)
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [
      JSON.stringify(
        items.map((i) => ({
          org_id: i.orgId,
          owner_user_id: i.ownerUserId,
          project_id: i.projectId,
          team_id: i.teamId,
          session_id: i.sessionId,
          scope: i.scope,
          kind: i.kind,
          source_platform: i.sourcePlatform,
          source_ref: i.sourceRef,
          title: i.title,
          content: i.content,
          content_hash: i.contentHash,
          file_path: i.filePath,
          tags: i.tags,
          metadata: i.metadata,
          token_count: i.tokenCount,
          occurred_at: i.occurredAt,
        })),
      ),
    ],
  );
  return { inserted: rows.map((r) => r.id), skipped: items.length - rows.length };
}

export async function getVisibleMemory(db: Db, ctx: AccessContext, id: string): Promise<Memory | null> {
  const { rows } = await db.query(
    `SELECT ${MEMORY_COLUMNS} FROM memories m WHERE m.id = $4 AND ${VISIBLE}`,
    [...visibilityParams(ctx), id],
  );
  return rows[0] ? mapMemory(rows[0]) : null;
}

/** Verilen id'lerden kullanıcının görebildiklerini döndürür (sıra korunmaz). */
export async function getVisibleMemories(db: Db, ctx: AccessContext, ids: string[]): Promise<Memory[]> {
  if (ids.length === 0) return [];
  const { rows } = await db.query(
    `SELECT ${MEMORY_COLUMNS} FROM memories m WHERE m.id = ANY($4::uuid[]) AND ${VISIBLE}`,
    [...visibilityParams(ctx), ids],
  );
  return rows.map(mapMemory);
}

export interface SearchOptions {
  query: string;
  orgId?: string;
  projectId?: string;
  kinds?: MemoryKind[];
  limit: number;
  /** Terim çıkarma ayarları (ölçüm/deney için); verilmezse varsayılanlar. */
  termOptions?: SearchTermOptions;
}

export interface SearchHit extends Memory {
  rank: number;
}

/**
 * Tam metin arama + yakınlık. Skor: ts_rank_cd * zaman ağırlığı (yarı ömür ≈ 30 gün).
 * ts_rank_cd normalizasyon bayrağı 1 (skor / (1 + log(belge uzunluğu))): uzun konuşma
 * mesajları yalnızca uzun oldukları için kısa karar kayıtlarının önüne geçmesin.
 *
 * Sorgu terimleri etkisiz kelimelerden arındırılıp OR ile aranır (doğal dil soruları için);
 * daha çok terim eşleşen kayıt ts_rank_cd ile öne çıkar. tsquery yalnızca
 * `extractSearchTerms` çıktısından kurulur — kullanıcı metni doğrudan to_tsquery'ye gitmez.
 */
export async function searchMemories(db: Db, ctx: AccessContext, opts: SearchOptions): Promise<SearchHit[]> {
  const terms = extractSearchTerms(opts.query, opts.termOptions);
  if (terms.length === 0) return [];
  const { rows } = await db.query(
    `WITH q AS (SELECT to_tsquery('simple', $4) AS tsq)
     SELECT ${MEMORY_COLUMNS},
            ts_rank_cd(m.tsv, q.tsq, 1) *
            (1.0 / (1.0 + EXTRACT(EPOCH FROM (now() - m.occurred_at)) / 2592000.0)) AS rank
       FROM memories m, q
      WHERE ${VISIBLE}
        AND m.tsv @@ q.tsq
        AND ($5::uuid IS NULL OR m.project_id = $5)
        AND ($6::text[] IS NULL OR m.kind = ANY($6))
      ORDER BY rank DESC, m.occurred_at DESC
      LIMIT $7`,
    [...visibilityParams(ctx, opts.orgId), toTsQueryText(terms), opts.projectId ?? null, opts.kinds ?? null, opts.limit],
  );
  return rows.map((r) => ({ ...mapMemory(r), rank: Number(r.rank) }));
}

/** Projedeki, kullanıcının görebildiği tüm hafızanın toplam tokenı (ölçüm tabanı). */
export async function sumVisibleTokens(
  db: Db,
  ctx: AccessContext,
  filter: { orgId?: string; projectId?: string },
): Promise<number> {
  const { rows } = await db.query(
    `SELECT COALESCE(SUM(m.token_count), 0)::int AS total FROM memories m
      WHERE ${VISIBLE} AND ($4::uuid IS NULL OR m.project_id = $4)`,
    [...visibilityParams(ctx, filter.orgId), filter.projectId ?? null],
  );
  return rows[0].total;
}

export async function listRecentMemories(
  db: Db,
  ctx: AccessContext,
  opts: { orgId?: string; projectId?: string; limit: number },
): Promise<Memory[]> {
  const { rows } = await db.query(
    `SELECT ${MEMORY_COLUMNS} FROM memories m
      WHERE ${VISIBLE} AND ($4::uuid IS NULL OR m.project_id = $4)
      ORDER BY m.occurred_at DESC LIMIT $5`,
    [...visibilityParams(ctx, opts.orgId), opts.projectId ?? null, opts.limit],
  );
  return rows.map(mapMemory);
}

/** Yalnızca kaydın sahibi silebilir (yumuşak silme). */
export async function softDeleteMemory(db: Db, ownerUserId: string, id: string): Promise<boolean> {
  const { rowCount } = await db.query(
    "UPDATE memories SET deleted_at = now() WHERE id = $1 AND owner_user_id = $2 AND deleted_at IS NULL",
    [id, ownerUserId],
  );
  return (rowCount ?? 0) > 0;
}

/** Bağlam başlıklarındaki yazar adları (görünür kayıtların sahipleri için). */
export async function displayNames(db: Db, userIds: string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const { rows } = await db.query("SELECT id, display_name FROM users WHERE id = ANY($1::uuid[])", [userIds]);
  return new Map(
    rows.filter((r) => r.display_name).map((r): [string, string] => [r.id, r.display_name]),
  );
}
