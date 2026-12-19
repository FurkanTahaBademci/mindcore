-- Client ID Metadata Documents (docs/MCP-OAUTH.md): client_id bir https adresi olan istemciler.
-- Üst veri belgesi sunucu tarafında alınır ve burada kaydedilir (izinler/kodlar oauth_clients'a bağlıdır).
-- kind: 'dcr' — dinamik kayıt (client_id = mcc_…); 'cimd' — client_id = belge adresi.
ALTER TABLE oauth_clients ADD COLUMN kind text NOT NULL DEFAULT 'dcr' CHECK (kind IN ('dcr','cimd'));
ALTER TABLE oauth_clients ADD COLUMN metadata_fetched_at timestamptz;
