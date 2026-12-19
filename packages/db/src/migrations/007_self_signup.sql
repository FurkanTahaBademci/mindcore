-- Kendi kendine kayıt (yönetici onaylı): yeni hesap durumları ve başvuru bilgileri.
--   pending  : kayıt oldu, yönetici onayı bekliyor (şifresi var, giriş yapamaz)
--   rejected : başvuru reddedildi; satır silinmez (tekrar başvurular görünür kalsın),
--              aynı e-postayla yeniden başvuru yapılabilir (durum yeniden 'pending' olur).

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_status_check;
ALTER TABLE users ADD CONSTRAINT users_status_check
  CHECK (status IN ('invited','active','suspended','pending','rejected'));

ALTER TABLE users
  -- Başvurudaki "ne için kullanacaksınız" notu (≤500 karakter).
  ADD COLUMN registration_note  text,
  -- Son başvuru zamanı (yeniden başvuruda güncellenir; created_at ilk kayıttır).
  ADD COLUMN applied_at         timestamptz,
  -- Kaç kez başvurdu (reddedildikten sonra tekrar başvurular için).
  ADD COLUMN application_count  integer NOT NULL DEFAULT 0,
  -- Onaylayan/reddeden yönetici ve zamanı.
  ADD COLUMN reviewed_at        timestamptz,
  ADD COLUMN reviewed_by        uuid REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX users_pending_idx ON users (applied_at) WHERE status = 'pending';
