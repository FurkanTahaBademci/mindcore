/**
 * Anlamsal arama için gömme (embedding) sağlayıcısı arayüzü.
 * Sağlayıcılar apps/api/src/modules/embeddings/providers.ts içinde.
 */
export interface Embedder {
  /** Veritabanında vektörlerin etiketlendiği kimlik, ör. "local:Xenova/paraphrase-multilingual-MiniLM-L12-v2". */
  readonly id: string;
  /** Bu sağlayıcı için önerilen en düşük kosinüs benzerliği (altı "alakasız" sayılır). */
  readonly minSimilarity: number;
  /** Birim uzunlukta (normalize) vektörler döndürür. */
  embed(texts: string[], kind: "query" | "document"): Promise<number[][]>;
}

export const SearchMode = ["hybrid", "keyword", "semantic"] as const;
export type SearchMode = (typeof SearchMode)[number];

/**
 * Metni, modelin girdi sınırına sığacak, örtüşen parçalara böler.
 * Mümkünse boşlukta keser. maxChunks aşılırsa metnin sonu dışarıda kalır.
 */
export function chunkText(text: string, size = 400, overlap = 80, maxChunks = 16): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= size) return clean ? [clean] : [];
  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length && chunks.length < maxChunks) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) {
      const space = clean.lastIndexOf(" ", end);
      if (space > start + size / 2) end = space;
    }
    chunks.push(clean.slice(start, end).trim());
    if (end >= clean.length) break;
    // Örtüşme bölgesindeki ilk kelime başından devam et (kelime ortasından değil).
    const from = Math.max(end - overlap, start + 1);
    const space = clean.indexOf(" ", from);
    start = space >= 0 && space < end ? space + 1 : from;
  }
  return chunks;
}

export interface FusedResult {
  id: string;
  score: number;
  /** Hangi sıralamalarda yer aldığı (listelerin adları). */
  sources: string[];
}

/**
 * Reciprocal Rank Fusion: farklı ölçekteki skorları (ts_rank, kosinüs) birleştirmek için
 * yalnızca sıralamayı kullanır. score = Σ 1 / (k + sıra).
 */
export function fuseRankings(lists: Record<string, string[]>, k = 60): FusedResult[] {
  const acc = new Map<string, FusedResult>();
  for (const [name, ids] of Object.entries(lists)) {
    ids.forEach((id, rank) => {
      const entry = acc.get(id) ?? { id, score: 0, sources: [] };
      entry.score += 1 / (k + rank + 1);
      entry.sources.push(name);
      acc.set(id, entry);
    });
  }
  return [...acc.values()].sort((a, b) => b.score - a.score);
}
