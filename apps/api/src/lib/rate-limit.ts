import { createHash } from "node:crypto";

/**
 * Bellek içi sabit pencereli sayaç (başarısız deneme ya da istek sayısı). Süreç başınadır:
 * birden çok API örneği çalıştırılırsa sınır örnek başına uygulanır (bkz. ARCHITECTURE
 * "Bilinen sınırlamalar").
 *
 * Bellek güvenliği: anahtarlar kısa bir özet olarak saklanır (saldırganın gönderdiği uzun
 * e-posta/IP metni bellekte tutulmaz) ve kayıt sayısı `maxEntries` ile sınırlıdır; dolduğunda
 * en eski kayıt atılır (Map ekleme sırasını korur). Her işlem O(1); tarama yapılmaz.
 */
export class FailureLimiter {
  private readonly entries = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly max: number,
    private readonly windowMs: number,
    private readonly maxEntries = 50_000,
  ) {}

  /** 16 baytlık SHA-256 özeti (base64url, 22 karakter). */
  private static digest(key: string): string {
    return createHash("sha256").update(key).digest("base64url").slice(0, 22);
  }

  private live(k: string, now: number) {
    const e = this.entries.get(k);
    if (!e) return undefined;
    if (e.resetAt <= now) {
      this.entries.delete(k);
      return undefined;
    }
    return e;
  }

  isBlocked(key: string, now = Date.now()): boolean {
    const e = this.live(FailureLimiter.digest(key), now);
    return e !== undefined && e.count >= this.max;
  }

  /** Sayacı bir artırır (başarısız deneme ya da yapılan istek). */
  fail(key: string, now = Date.now()): void {
    const k = FailureLimiter.digest(key);
    const e = this.live(k, now);
    if (e) {
      e.count++;
      return;
    }
    if (this.entries.size >= this.maxEntries) {
      // En eski kaydı at (Map ekleme sırası = en eski pencere başlangıcı).
      const oldest = this.entries.keys().next().value;
      if (oldest !== undefined) this.entries.delete(oldest);
    }
    this.entries.set(k, { count: 1, resetAt: now + this.windowMs });
  }

  /** İsteği sayar ve sınır aşıldıysa true döner (istek başına sınır için). */
  hit(key: string, now = Date.now()): boolean {
    this.fail(key, now);
    return (this.live(FailureLimiter.digest(key), now)?.count ?? 0) > this.max;
  }

  reset(key: string): void {
    this.entries.delete(FailureLimiter.digest(key));
  }

  /** Test ve izleme için. */
  get size(): number {
    return this.entries.size;
  }
}
