import { homedir } from "node:os";
import { join } from "node:path";
import { CHUNKER, type Embedder } from "@mindcore/core";
import type { EmbeddingConfig } from "../../config.ts";

/**
 * Model bazlı varsayılan benzerlik eşikleri. Değerler küçük bir Türkçe/İngilizce
 * örnek setinde ölçüldü (konu dışı sorgular ≤ 0.09, doğru eşleşmeler ≥ 0.16).
 * Bilinmeyen modelde eşik uygulanmaz.
 */
const MIN_SIMILARITY: Record<string, number> = {
  "Xenova/paraphrase-multilingual-MiniLM-L12-v2": 0.15,
};

/**
 * get_context eşiği (bağlama girmek için). Gerçek konuşma verisinde (~120 kayıt) konu dışı
 * sorguların en iyi benzerliği 0.23–0.39, doğru kayıtlarınki 0.45–0.65 ölçüldü; 0.15
 * konu dışını elemiyordu. Ayrıntı ve ölçüm sınırları: docs/ARCHITECTURE.md §5.1.
 */
const CONTEXT_MIN_SIMILARITY: Record<string, number> = {
  "Xenova/paraphrase-multilingual-MiniLM-L12-v2": 0.42,
};

/** Vektör kimliği: model + parçalama sürümü (parçalama değişince yeniden vektörleştirme tetiklenir). */
const vectorId = (provider: string, model: string) => `${provider}:${model}#${CHUNKER.version}`;

type FeatureExtractor = (
  texts: string[],
  opts: { pooling: "mean"; normalize: boolean },
) => Promise<{ tolist(): number[][] }>;

/**
 * Yerel model (transformers.js, ONNX). İlk kullanımda model indirilir ve önbelleğe alınır;
 * veri makineden çıkmaz.
 */
export function localEmbedder(cfg: EmbeddingConfig): Embedder {
  let loading: Promise<FeatureExtractor> | null = null;
  const isE5 = /e5/i.test(cfg.model);

  const load = () =>
    (loading ??= (async () => {
      const tf = await import("@huggingface/transformers");
      tf.env.cacheDir = cfg.cacheDir ?? join(homedir(), ".cache", "mindcore", "models");
      return (await tf.pipeline("feature-extraction", cfg.model, { dtype: "q8" })) as unknown as FeatureExtractor;
    })().catch((err) => {
      loading = null; // sonraki denemede yeniden yükle
      throw err;
    }));

  return {
    id: vectorId("local", cfg.model),
    minSimilarity: cfg.minSimilarity ?? MIN_SIMILARITY[cfg.model] ?? 0,
    contextMinSimilarity: CONTEXT_MIN_SIMILARITY[cfg.model],
    async embed(texts, kind) {
      const extract = await load();
      const input = isE5 ? texts.map((t) => (kind === "query" ? "query: " : "passage: ") + t) : texts;
      const out: number[][] = [];
      for (let i = 0; i < input.length; i += 32) {
        const res = await extract(input.slice(i, i + 32), { pooling: "mean", normalize: true });
        out.push(...res.tolist());
      }
      return out;
    },
  };
}

/** OpenAI uyumlu /embeddings uç noktası (OpenAI, Azure, Ollama, LM Studio, vLLM…). */
export function openAiEmbedder(cfg: EmbeddingConfig): Embedder {
  const url = cfg.baseUrl.replace(/\/$/, "") + "/embeddings";
  return {
    id: vectorId("openai", `${cfg.model}${cfg.dimensions ? `:${cfg.dimensions}` : ""}`),
    minSimilarity: cfg.minSimilarity ?? 0,
    async embed(texts) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += 96) {
        const res = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {}),
          },
          body: JSON.stringify({
            model: cfg.model,
            input: texts.slice(i, i + 96),
            ...(cfg.dimensions ? { dimensions: cfg.dimensions } : {}),
          }),
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) throw new Error(`embedding API ${res.status}: ${(await res.text()).slice(0, 300)}`);
        const body = (await res.json()) as { data: Array<{ index: number; embedding: number[] }> };
        out.push(...body.data.sort((a, b) => a.index - b.index).map((d) => normalize(d.embedding)));
      }
      return out;
    },
  };
}

function normalize(v: number[]): number[] {
  const len = Math.hypot(...v) || 1;
  return v.map((x) => x / len);
}

export function createEmbedder(cfg: EmbeddingConfig): Embedder | null {
  switch (cfg.provider) {
    case "local":
      return localEmbedder(cfg);
    case "openai":
      return openAiEmbedder(cfg);
    case "none":
      return null;
  }
}
