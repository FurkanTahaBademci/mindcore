-- Organizasyona katılma daveti (docs/TEAMS.md): kayıtlı bir kullanıcı, kendisi kabul etmeden üye olmaz.
-- Kabul, ret ve iptal satırı siler; bekleyen davet dışında durum tutulmaz.
CREATE TABLE org_invites (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('owner','admin','member')),
  -- Kabul anında davet edenin yetkisi yeniden denetlenir.
  invited_by  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, user_id)
);
CREATE INDEX org_invites_user_idx ON org_invites (user_id);
CREATE INDEX org_invites_inviter_idx ON org_invites (invited_by);
