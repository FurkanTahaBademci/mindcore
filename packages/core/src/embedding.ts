/**
 * Anlamsal arama için gömme (embedding) sağlayıcısı arayüzü.
 * Sağlayıcılar apps/api/src/modules/embeddings/providers.ts içinde.
 */
export interface Embedder {
  /** Veritabanında vektörlerin etiketlendiği kimlik, ör. "local:Xenova/paraphrase-multilingual-MiniLM-L12-v2". */
  readonly id: string;
  /** Bu sağlayıcı için önerilen en düşük kosinüs benzerliği (altı "alakasız" sayılır). */
  readonly minSimilarity: number;
  /**
   * get_context için daha sıkı eşik: bunun altındaki kayıt ancak yeterli kelime eşleşmesiyle
   * bağlama girer. Verilmezse minSimilarity kullanılır. Açık arama (search) bu eşiği kullanmaz.
   */
  readonly contextMinSimilarity?: number;
  /** Birim uzunlukta (normalize) vektörler döndürür. */
  embed(texts: string[], kind: "query" | "document"): Promise<number[][]>;
}

export const SearchMode = ["hybrid", "keyword", "semantic"] as const;
export type SearchMode = (typeof SearchMode)[number];

/**
 * Parçalama ayarları. MiniLM ailesi 128 token'dan sonrasını sessizce keser; 400 karakterlik
 * parçaların %5–8'i bu sınırı aşıyordu (gerçek konuşma verisinde ölçüldü). 300 karakter
 * Türkçe/İngilizce karışık metinde ≈ 60–100 token'dır.
 *
 * `version` vektör kimliğine (Embedder.id) eklenir: ayarlar değişince kimlik değişir ve
 * işçi tüm kayıtları yeni parçalarla baştan vektörleştirir (eski vektörler aramada kullanılmaz).
 * Ayar değiştiren herkes sürümü de artırmalı.
 */
export const CHUNKER = { size: 300, overlap: 60, maxChunks: 24, version: "c2" } as const;

export interface ChunkSpan {
  /** Boşlukları tekleştirilmiş metindeki [start, end) aralığı. */
  start: number;
  end: number;
  text: string;
}

/** Boşlukları tekleştirilmiş metin; parça konumları bu metne göredir. */
export const normalizeForChunking = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Metni, modelin girdi sınırına sığacak, örtüşen parçalara böler ve konumlarını döndürür.
 * Mümkünse boşlukta keser. maxChunks aşılırsa metnin sonu dışarıda kalır.
 */
export function chunkSpans(
  text: string,
  size: number = CHUNKER.size,
  overlap: number = CHUNKER.overlap,
  maxChunks: number = CHUNKER.maxChunks,
): ChunkSpan[] {
  const clean = normalizeForChunking(text);
  if (clean.length <= size) return clean ? [{ start: 0, end: clean.length, text: clean }] : [];
  const spans: ChunkSpan[] = [];
  let start = 0;
  while (start < clean.length && spans.length < maxChunks) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) {
      const space = clean.lastIndexOf(" ", end);
      if (space > start + size / 2) end = space;
    }
    spans.push({ start, end, text: clean.slice(start, end).trim() });
    if (end >= clean.length) break;
    // Örtüşme bölgesindeki ilk kelime başından devam et (kelime ortasından değil).
    const from = Math.max(end - overlap, start + 1);
    const space = clean.indexOf(" ", from);
    start = space >= 0 && space < end ? space + 1 : from;
  }
  return spans;
}

export function chunkText(
  text: string,
  size: number = CHUNKER.size,
  overlap: number = CHUNKER.overlap,
  maxChunks: number = CHUNKER.maxChunks,
): string[] {
  return chunkSpans(text, size, overlap, maxChunks).map((s) => s.text);
}

/** Bir kaydın vektörleştirilen metni (başlık + dosya yolu + içerik). İşçi ve paketleyici aynısını kullanır. */
export function embeddingText(m: { title: string | null; filePath: string | null; content: string }): string {
  return [m.title, m.filePath, m.content].filter(Boolean).join("\n");
}

/**
 * Vektör aramasının bulduğu en iyi parçanın kayıt içeriğindeki (content) yaklaşık karakter konumu.
 * Uzun kayıtlarda paketleyici baştan değil bu konum çevresinden alıntı yapar.
 */
export function chunkContentOffset(
  m: { title: string | null; filePath: string | null; content: string },
  chunkIndex: number,
): number {
  const full = embeddingText(m);
  const span = chunkSpans(full)[chunkIndex];
  if (!span) return 0;
  // Tekleştirilmiş konumu özgün metindeki konuma çevir.
  let norm = 0;
  let i = 0;
  while (i < full.length && /\s/.test(full[i]!)) i++; // trim
  for (; i < full.length && norm < span.start; i++) {
    if (/\s/.test(full[i]!)) {
      while (i + 1 < full.length && /\s/.test(full[i + 1]!)) i++;
    }
    norm++;
  }
  const prefix = full.length - m.content.length;
  return Math.max(0, Math.min(m.content.length, i - prefix));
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
