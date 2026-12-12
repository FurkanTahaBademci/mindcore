-- MINDCORE ilk şema: çok kullanıcılı (multi-tenant) kimlik + hafıza
CREATE EXTENSION IF NOT EXISTS citext;

-- Kimlik ---------------------------------------------------------------
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext NOT NULL UNIQUE,
  display_name  text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Her kullanıcının en az bir organizasyonu olur (kişisel çalışma alanı da bir org'dur).
CREATE TABLE organizations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text NOT NULL,
  slug        text NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE org_members (
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('owner','admin','member')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX org_members_user_idx ON org_members(user_id);

CREATE TABLE teams (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, name)
);

CREATE TABLE team_members (
  team_id     uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('maintainer','member')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX team_members_user_idx ON team_members(user_id);

-- Cihaz/eklenti başına API anahtarı. Yalnızca SHA-256 özeti saklanır.
CREATE TABLE api_keys (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name          text NOT NULL,
  key_prefix    text NOT NULL,
  key_hash      text NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz
);
CREATE INDEX api_keys_user_idx ON api_keys(user_id);

-- Projeler ---------------------------------------------------------------
CREATE TABLE projects (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  team_id     uuid REFERENCES teams(id) ON DELETE SET NULL,
  name        text NOT NULL,
  slug        text NOT NULL,
  repo_url    text,
  created_by  uuid NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, slug)
);

-- Bir yapay zekâ aracındaki tek bir çalışma oturumu.
CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id   uuid REFERENCES projects(id) ON DELETE SET NULL,
  platform     text NOT NULL,
  external_id  text NOT NULL,
  title        text,
  started_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, platform, external_id)
);

-- Hafıza -----------------------------------------------------------------
CREATE TABLE memories (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  owner_user_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id      uuid REFERENCES projects(id) ON DELETE SET NULL,
  team_id         uuid REFERENCES teams(id) ON DELETE CASCADE,
  session_id      uuid REFERENCES sessions(id) ON DELETE SET NULL,
  scope           text NOT NULL CHECK (scope IN ('personal','team','org')),
  kind            text NOT NULL CHECK (kind IN ('message','conversation','code','file','decision','note','summary')),
  source_platform text NOT NULL,
  source_ref      text,
  title           text,
  content         text NOT NULL,
  content_hash    text NOT NULL,
  file_path       text,
  tags            text[] NOT NULL DEFAULT '{}',
  metadata        jsonb NOT NULL DEFAULT '{}',
  token_count     integer NOT NULL,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz,
  -- 'simple' sözlüğü: Türkçe/İngilizce karışık içerikte kök bulma yapmaz ama dil bağımsızdır.
  tsv tsvector GENERATED ALWAYS AS (
    setweight(to_tsvector('simple', coalesce(title, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(file_path, '')), 'A') ||
    setweight(to_tsvector('simple', content), 'B')
  ) STORED,
  CHECK (scope <> 'team' OR team_id IS NOT NULL),
  -- Aynı platform kaydı aynı kullanıcı için iki kez yazılmaz (NULL source_ref serbest).
  UNIQUE (owner_user_id, source_platform, source_ref)
);
CREATE INDEX memories_tsv_idx      ON memories USING gin (tsv);
CREATE INDEX memories_org_idx      ON memories (org_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX memories_project_idx  ON memories (project_id, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX memories_owner_idx    ON memories (owner_user_id) WHERE deleted_at IS NULL;
CREATE INDEX memories_team_idx     ON memories (team_id) WHERE deleted_at IS NULL;
CREATE INDEX memories_file_idx     ON memories (project_id, file_path) WHERE file_path IS NOT NULL;

-- Kayıtlar arası ilişki (ör. karar -> ilgili dosya, özet -> mesajlar).
CREATE TABLE memory_links (
  from_id    uuid NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  to_id      uuid NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  relation   text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (from_id, to_id, relation)
);

-- Ölçüm: araştırma sorusunu (token tasarrufu) yanıtlamak için her bağlam isteği kaydedilir.
CREATE TABLE retrieval_logs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id           uuid REFERENCES organizations(id) ON DELETE CASCADE,
  project_id       uuid REFERENCES projects(id) ON DELETE SET NULL,
  channel          text NOT NULL,           -- 'api' | 'mcp'
  query            text NOT NULL,
  token_budget     integer NOT NULL,
  candidate_count  integer NOT NULL,
  candidate_tokens integer NOT NULL,        -- eşleşen kayıtların toplam tokenı
  returned_count   integer NOT NULL,
  returned_tokens  integer NOT NULL,        -- modele gerçekte gönderilen
  project_tokens   integer,                 -- projedeki tüm görünür hafızanın tokenı (karşılaştırma tabanı)
  latency_ms       integer NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX retrieval_logs_user_idx ON retrieval_logs (user_id, created_at DESC);
