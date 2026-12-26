-- Hafıza kayıtlarına yorumlar (docs/SHARING.md).
-- Yorumun ayrı bir kapsamı yoktur: görünürlüğü her zaman bağlı olduğu kayıttan gelir.
CREATE TABLE memory_comments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  memory_id       uuid NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  author_user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content         text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);
CREATE INDEX memory_comments_memory_idx ON memory_comments (memory_id, created_at) WHERE deleted_at IS NULL;
