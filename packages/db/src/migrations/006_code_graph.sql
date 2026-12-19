-- Kod grafiği (graphify entegrasyonu, docs/CODE-GRAPH.md).
-- Grafik ve kaynak kod proje başına anlık görüntü (snapshot) olarak saklanır; aktif snapshot
-- code_graph_active ile atomik olarak değişir. Proje başına en fazla 2 snapshot (aktif + işlenen).

-- pg_trgm: etiket ve kod araması için trigram indeksleri. Eklenti yoksa (ör. bazı gömülü
-- kurulumlar) indeksler atlanır; sorgular aynı kalır (ILIKE / regex), yalnızca daha yavaştır.
DO $$
BEGIN
  CREATE EXTENSION IF NOT EXISTS pg_trgm;
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'pg_trgm kullanılamıyor; trigram indeksleri atlanacak (%)', SQLERRM;
END $$;

CREATE TABLE code_graph_snapshots (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','ready','failed')),
  error             text,
  graphify_version  text,
  schema_version    integer,
  commit_sha        text,
  has_graph         boolean NOT NULL DEFAULT false,
  has_source        boolean NOT NULL DEFAULT false,
  node_count        integer NOT NULL DEFAULT 0,
  edge_count        integer NOT NULL DEFAULT 0,
  file_count        integer NOT NULL DEFAULT 0,
  community_count   integer NOT NULL DEFAULT 0,
  -- Yükleme istatistikleri: reddedilen dosyalar (gizli/ikili/büyük), maskeleme sayısı vb.
  stats             jsonb NOT NULL DEFAULT '{}',
  -- Yükleme anında hesaplanan özet: en bağlantılı düğümler, alt sistemler, ilişki dağılımı.
  summary           jsonb NOT NULL DEFAULT '{}',
  created_by        uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  started_at        timestamptz,
  finished_at       timestamptz
);
CREATE INDEX code_graph_snapshots_project_idx ON code_graph_snapshots (project_id, created_at DESC);

-- Projenin aktif (sorgulanan) snapshot'ı. Değişim tek UPDATE/INSERT ile atomiktir.
CREATE TABLE code_graph_active (
  project_id    uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  snapshot_id   uuid NOT NULL REFERENCES code_graph_snapshots(id) ON DELETE CASCADE,
  activated_at  timestamptz NOT NULL DEFAULT now()
);

-- Düğümler. idx snapshot içi tamsayı kimliktir (bağlantılar bununla tutulur, metin kimlikten küçük).
-- node_key snapshot'tan bağımsızdır: dosya düğümünde dosya yolu, diğerlerinde "yol#etiket".
CREATE TABLE code_nodes (
  snapshot_id   uuid NOT NULL REFERENCES code_graph_snapshots(id) ON DELETE CASCADE,
  idx           integer NOT NULL,
  node_id       text NOT NULL,
  label         text NOT NULL,
  kind          text,
  source_file   text,
  line          integer,
  community     integer,
  node_key      text,
  in_degree     integer NOT NULL DEFAULT 0,
  out_degree    integer NOT NULL DEFAULT 0,
  degree        integer NOT NULL DEFAULT 0,
  PRIMARY KEY (snapshot_id, idx)
);
CREATE UNIQUE INDEX code_nodes_node_id_idx ON code_nodes (snapshot_id, node_id);
CREATE INDEX code_nodes_label_idx ON code_nodes (snapshot_id, lower(label));
CREATE INDEX code_nodes_file_idx ON code_nodes (snapshot_id, source_file);
CREATE INDEX code_nodes_key_idx ON code_nodes (snapshot_id, node_key);
CREATE INDEX code_nodes_degree_idx ON code_nodes (snapshot_id, degree DESC);

CREATE TABLE code_edges (
  snapshot_id       uuid NOT NULL REFERENCES code_graph_snapshots(id) ON DELETE CASCADE,
  src               integer NOT NULL,
  dst               integer NOT NULL,
  relation          text NOT NULL,
  confidence        text,
  confidence_score  real,
  source_file       text,
  line              integer
);
CREATE INDEX code_edges_src_idx ON code_edges (snapshot_id, src);
CREATE INDEX code_edges_dst_idx ON code_edges (snapshot_id, dst);

-- Alt sistemler (graphify topluluk numarası).
CREATE TABLE code_communities (
  snapshot_id  uuid NOT NULL REFERENCES code_graph_snapshots(id) ON DELETE CASCADE,
  community    integer NOT NULL,
  name         text,
  size         integer NOT NULL,
  top_nodes    jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (snapshot_id, community)
);

-- Kaynak kod (git archive). İçerik redact'ten geçmiş hâliyle saklanır.
CREATE TABLE code_files (
  snapshot_id  uuid NOT NULL REFERENCES code_graph_snapshots(id) ON DELETE CASCADE,
  path         text NOT NULL,
  content      text NOT NULL,
  sha256       text NOT NULL,
  size         integer NOT NULL,
  line_count   integer NOT NULL,
  language     text,
  PRIMARY KEY (snapshot_id, path)
);
CREATE INDEX code_files_lower_path_idx ON code_files (snapshot_id, lower(path));

-- Hafıza ↔ kod bağları; node_key snapshot'tan bağımsız olduğu için grafik yenilenince korunur.
CREATE TABLE memory_code_links (
  memory_id   uuid NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  node_key    text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('file_path','path_mention','symbol')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (memory_id, node_key)
);
CREATE INDEX memory_code_links_key_idx ON memory_code_links (project_id, node_key);

-- Tek kullanımlık yükleme adresleri. Yalnızca SHA-256 özeti saklanır; 10 dk geçerli,
-- proje + kullanıcıya bağlı. complete sonrası used_at yazılır, adres yükleme için geçersizleşir.
CREATE TABLE code_graph_uploads (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash          text NOT NULL UNIQUE,
  project_id          uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at          timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  graph_size          bigint,
  source_size         bigint,
  commit_sha          text,
  used_at             timestamptz,
  snapshot_id         uuid REFERENCES code_graph_snapshots(id) ON DELETE SET NULL
);
CREATE INDEX code_graph_uploads_expires_idx ON code_graph_uploads (expires_at);

-- Trigram indeksleri yalnızca eklenti varsa.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm') THEN
    CREATE INDEX code_nodes_label_trgm_idx ON code_nodes USING gin (label gin_trgm_ops);
    CREATE INDEX code_nodes_file_trgm_idx ON code_nodes USING gin (source_file gin_trgm_ops);
    CREATE INDEX code_files_content_trgm_idx ON code_files USING gin (content gin_trgm_ops);
  END IF;
END $$;
