-- Tek tıkla MCP bağlantısı: OAuth 2.1 yetkilendirme sunucusu (docs/MCP-OAUTH.md).
-- Tüm gizli değerler (kod, erişim ve yenileme belirteçleri) yalnızca SHA-256 özetiyle saklanır.

-- Dinamik kayıtla (RFC 7591) gelen genel istemciler (token_endpoint_auth_method = none).
CREATE TABLE oauth_clients (
  client_id      text PRIMARY KEY,
  name           text NOT NULL,
  uri            text,
  redirect_uris  text[] NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  last_used_at   timestamptz,
  created_ip     text
);

-- Bekleyen yetki istekleri (/oauth/authorize → SPA /connect/:id). user_id ilk GET'te bağlanır.
CREATE TABLE oauth_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id       text NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  redirect_uri    text NOT NULL,
  code_challenge  text NOT NULL,
  state           text,
  scope           text NOT NULL,
  resource        text NOT NULL,
  user_id         uuid REFERENCES users(id) ON DELETE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  decided_at      timestamptz
);
CREATE INDEX oauth_requests_expires_idx ON oauth_requests (expires_at);

-- Kullanıcının bir istemciye verdiği izin. Etkin izin (kullanıcı, istemci) başına tektir.
CREATE TABLE oauth_grants (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id     text NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  scope         text NOT NULL,
  resource      text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz
);
CREATE UNIQUE INDEX oauth_grants_active_uq ON oauth_grants (user_id, client_id) WHERE revoked_at IS NULL;

-- Yetki kodları: tek kullanımlık, 60 sn. Kullanılınca grant_id yazılır (yeniden kullanımda izin iptal edilir).
CREATE TABLE oauth_codes (
  code_hash       text PRIMARY KEY,
  request_id      uuid REFERENCES oauth_requests(id) ON DELETE SET NULL,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_id       text NOT NULL REFERENCES oauth_clients(client_id) ON DELETE CASCADE,
  redirect_uri    text NOT NULL,
  code_challenge  text NOT NULL,
  scope           text NOT NULL,
  resource        text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  used_at         timestamptz,
  grant_id        uuid REFERENCES oauth_grants(id) ON DELETE CASCADE
);

-- Erişim (mco_, 1 saat) ve yenileme (mcr_, 90 gün) belirteçleri.
-- Yenileme dönüşümlüdür: kullanılan belirteç iptal edilir ve replaced_by yenisini gösterir.
CREATE TABLE oauth_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash   text NOT NULL UNIQUE,
  grant_id     uuid NOT NULL REFERENCES oauth_grants(id) ON DELETE CASCADE,
  kind         text NOT NULL CHECK (kind IN ('access','refresh')),
  resource     text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  replaced_by  uuid REFERENCES oauth_tokens(id) ON DELETE SET NULL
);
CREATE INDEX oauth_tokens_grant_idx ON oauth_tokens (grant_id) WHERE revoked_at IS NULL;
