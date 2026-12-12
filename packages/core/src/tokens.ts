/**
 * Yaklaşık token sayısı (≈ 4 karakter / token).
 *
 * Bu bir tahmindir; modele özgü tokenizer ile ölçüm yapılmadan token
 * tasarrufu iddia edilmemelidir. Ölçüm aşamasında bu fonksiyon gerçek bir
 * tokenizer ile değiştirilebilir (tek giriş noktası burası).
 */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Metni yaklaşık token sınırına göre kırpar. */
export function truncateToTokens(text: string, maxTokens: number): string {
  const maxChars = Math.max(0, maxTokens * 4);
  if (text.length <= maxChars) return text;
  const marker = "\n…[kırpıldı]";
  return text.slice(0, Math.max(0, maxChars - marker.length)) + marker;
}
