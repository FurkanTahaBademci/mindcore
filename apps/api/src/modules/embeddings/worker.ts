import { chunkText, type Embedder } from "@mindcore/core";
import { findPendingEmbeddings, markEmbeddingFailed, saveEmbeddings, type Db, type PendingEmbedding } from "@mindcore/db";

interface Logger {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
}

export interface WorkerOptions {
  batchSize?: number;
  intervalMs?: number;
  maxAttempts?: number;
}

const textOf = (m: PendingEmbedding) => [m.title, m.filePath, m.content].filter(Boolean).join("\n");

/**
 * Arka plan vektör işçisi. Kayıt eklemeyi yavaşlatmamak için vektörler ayrı üretilir:
 * yeni kayıtta kick() ile uyanır, ayrıca belirli aralıklarla bekleyenleri tarar
 * (yeniden başlatma, model değişikliği ve başarısız denemeler için).
 * Birden fazla API örneğinde de güvenlidir: aynı kayıt iki kez işlenirse sonuç aynıdır.
 */
export class EmbeddingWorker {
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | null = null;
  private again = false;
  private readonly batchSize: number;
  private readonly intervalMs: number;
  private readonly maxAttempts: number;

  constructor(
    private readonly db: Db,
    private readonly embedder: Embedder,
    private readonly log: Logger,
    opts: WorkerOptions = {},
  ) {
    this.batchSize = opts.batchSize ?? 16;
    this.intervalMs = opts.intervalMs ?? 10_000;
    this.maxAttempts = opts.maxAttempts ?? 6;
  }

  start(): void {
    this.timer = setInterval(() => this.kick(), this.intervalMs);
    this.timer.unref();
    this.kick();
  }

  kick(): void {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = this.drain()
      .catch((err) => this.log.error({ err }, "vektör işçisi hatası"))
      .finally(() => {
        this.running = null;
        if (this.again) {
          this.again = false;
          this.kick();
        }
      });
  }

  /** Bekleyen iş bitene kadar bekler (testler ve kapanış için). */
  async idle(): Promise<void> {
    while (this.running) await this.running;
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.again = false;
    await this.idle();
  }

  private async drain(): Promise<void> {
    for (;;) {
      const processed = await this.runOnce();
      if (processed === 0) return;
    }
  }

  /** Bir grup kaydı işler; işlenen (başarılı veya başarısız) kayıt sayısını döndürür. */
  async runOnce(): Promise<number> {
    const model = this.embedder.id;
    const pending = await findPendingEmbeddings(this.db, model, this.batchSize, this.maxAttempts);
    if (pending.length === 0) return 0;

    const chunked = pending.map((m) => ({ memory: m, chunks: chunkText(textOf(m)) }));
    try {
      const vectors = await this.embedder.embed(chunked.flatMap((c) => c.chunks), "document");
      let offset = 0;
      for (const { memory, chunks } of chunked) {
        await saveEmbeddings(this.db, memory.id, model, vectors.slice(offset, offset + chunks.length));
        offset += chunks.length;
      }
      this.log.info({ count: pending.length, model }, "vektörler üretildi");
    } catch (batchErr) {
      // Grup başarısızsa sorunlu kaydı ayırmak için tek tek dene.
      this.log.warn({ err: batchErr }, "toplu vektör üretimi başarısız, tek tek deneniyor");
      let failures = 0;
      for (const { memory, chunks } of chunked) {
        try {
          await saveEmbeddings(this.db, memory.id, model, await this.embedder.embed(chunks, "document"));
        } catch (err) {
          failures++;
          await markEmbeddingFailed(this.db, memory.id, model, (err as Error).message);
        }
      }
      // Hepsi başarısızsa sağlayıcı erişilemiyor olabilir: bu turu bitir, geri çekilme devreye girsin.
      if (failures === chunked.length) return 0;
    }
    return pending.length;
  }
}
