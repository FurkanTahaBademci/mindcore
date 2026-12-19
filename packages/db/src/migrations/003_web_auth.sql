-- Web paneli kimliği: şifre, hesap durumu, platform yöneticisi, oturum çerezleri ve davetler.
-- Mevcut kullanıcılar 'active' kalır (CLI ile açılmış, yalnızca API anahtarı kullanan hesaplar).

ALTER TABLE users
  ADD COLUMN password_hash  text,
  ADD COLUMN status         text NOT NULL DEFAULT 'active' CHECK (status IN ('invited','active','suspended')),
  ADD COLUMN is_admin       boolean NOT NULL DEFAULT false,
  ADD COLUMN last_login_at  timestamptz;

-- Web oturumları. Çerezdeki belirtecin yalnızca SHA-256 özeti saklanır.
CREATE TABLE web_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash    text NOT NULL UNIQUE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  revoked_at    timestamptz,
  user_agent    text,
  ip            text
);
CREATE INDEX web_sessions_user_idx ON web_sessions (user_id) WHERE revoked_at IS NULL;

-- Davet ve şifre sıfırlama bağlantıları (tek kullanımlık). Yalnızca SHA-256 özeti saklanır.
CREATE TABLE invitations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash  text NOT NULL UNIQUE,
  email       citext NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('invite','reset')),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Davet kabul edilince bu org'a 'member' olarak katılır; NULL ise kişisel org açılır.
  org_id      uuid REFERENCES organizations(id) ON DELETE SET NULL,
  invited_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  revoked_at  timestamptz
);
CREATE INDEX invitations_pending_idx ON invitations (user_id) WHERE used_at IS NULL AND revoked_at IS NULL;
