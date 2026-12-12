-- Faz 2: anlamsal arama. pgvector gerektirir (docker imajı pgvector/pgvector, PGlite vector eklentisi).
CREATE EXTENSION IF NOT EXISTS vector;

-- Boyut sabitlenmez: farklı modeller (384, 768, 1536…) yan yana durabilir, model sütunu ayırır.
-- Faz 3'te ölçek için model başına ifade indeksi (HNSW, embedding::vector(N)) eklenecek.
CREATE TABLE memory_embeddings (
  memory_id   uuid NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  model       text NOT NULL,
  chunk_index integer NOT NULL,
  embedding   vector NOT NULL,
  PRIMARY KEY (memory_id, model, chunk_index)
);
CREATE INDEX memory_embeddings_model_idx ON memory_embeddings (model, memory_id);

-- Hangi kaydın hangi modelle işlendiği; başarısız denemeler geri çekilmeyle tekrarlanır.
CREATE TABLE embedding_state (
  memory_id  uuid NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  model      text NOT NULL,
  chunks     integer NOT NULL DEFAULT 0,
  attempts   integer NOT NULL DEFAULT 0,
  error      text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (memory_id, model)
);

-- Deneylerde arama modlarını karşılaştırabilmek için.
ALTER TABLE retrieval_logs ADD COLUMN mode text NOT NULL DEFAULT 'keyword';
