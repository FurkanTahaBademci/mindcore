/**
 * Bağımlılıksız tar okuyucu (ustar + pax + GNU uzun ad). `git archive --format=tar` çıktısı için
 * yeterlidir: düzenli dosyalar, dizinler, pax genel başlığı (git commit SHA'sı "comment" alanında),
 * pax dosya başlığı (path/size) ve GNU 'L' uzun adlar. Bağlantılar ve özel dosyalar atlanır.
 */

export interface TarEntry {
  path: string;
  size: number;
  type: "file" | "other";
  /** Yalnızca istenirse (read=true) doldurulur. */
  content?: Buffer;
}

export class TarError extends Error {}

/** Asenkron bayt kaynağından tam n bayt okumak için küçük tampon. */
class ByteReader {
  private chunks: Buffer[] = [];
  private buffered = 0;
  private done = false;
  constructor(private readonly it: AsyncIterator<Buffer>) {}

  private async fill(n: number): Promise<boolean> {
    while (this.buffered < n && !this.done) {
      const r = await this.it.next();
      if (r.done) this.done = true;
      else {
        const b = Buffer.isBuffer(r.value) ? r.value : Buffer.from(r.value);
        this.chunks.push(b);
        this.buffered += b.length;
      }
    }
    return this.buffered >= n;
  }

  async read(n: number): Promise<Buffer | null> {
    if (!(await this.fill(n))) return null;
    const out = Buffer.allocUnsafe(n);
    let off = 0;
    while (off < n) {
      const head = this.chunks[0]!;
      const take = Math.min(head.length, n - off);
      head.copy(out, off, 0, take);
      off += take;
      if (take === head.length) this.chunks.shift();
      else this.chunks[0] = head.subarray(take);
    }
    this.buffered -= n;
    return out;
  }

  async skip(n: number): Promise<boolean> {
    let left = n;
    while (left > 0) {
      if (this.buffered === 0 && !(await this.fill(1))) return false;
      const head = this.chunks[0]!;
      const take = Math.min(head.length, left);
      if (take === head.length) this.chunks.shift();
      else this.chunks[0] = head.subarray(take);
      this.buffered -= take;
      left -= take;
    }
    return true;
  }
}

const cstr = (b: Buffer, start: number, len: number) => {
  const slice = b.subarray(start, start + len);
  const nul = slice.indexOf(0);
  return (nul >= 0 ? slice.subarray(0, nul) : slice).toString("utf8");
};

function parseSize(b: Buffer): number {
  const field = b.subarray(124, 136);
  // GNU base-256 (büyük dosyalar)
  if (field[0]! & 0x80) {
    let v = 0;
    for (let i = 1; i < field.length; i++) v = v * 256 + field[i]!;
    return v;
  }
  const s = cstr(b, 124, 12).trim();
  if (!s) return 0;
  const v = parseInt(s, 8);
  if (!Number.isFinite(v) || v < 0) throw new TarError("tar: geçersiz boyut alanı");
  return v;
}

function checksumOk(b: Buffer): boolean {
  const stored = parseInt(cstr(b, 148, 8).trim(), 8);
  if (!Number.isFinite(stored)) return false;
  let sum = 0;
  for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 0x20 : b[i]!;
  return sum === stored;
}

/** "uzunluk anahtar=değer\n" kayıtları. */
function parsePax(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  let off = 0;
  while (off < buf.length) {
    const sp = buf.indexOf(0x20, off);
    if (sp < 0) break;
    const len = parseInt(buf.subarray(off, sp).toString("ascii"), 10);
    if (!Number.isFinite(len) || len <= 0 || off + len > buf.length) break;
    const rec = buf.subarray(sp + 1, off + len - 1).toString("utf8");
    const eq = rec.indexOf("=");
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    off += len;
  }
  return out;
}

const pad = (n: number) => (512 - (n % 512)) % 512;
/** pax/GNU uzun ad başlıklarının en fazla boyutu (bellek koruması). */
const MAX_META = 1024 * 1024;

export interface TarCallbacks {
  /** pax genel başlığı ("g"). git archive commit SHA'sını "comment" anahtarına yazar. */
  onGlobal?(headers: Record<string, string>): void;
  /** Dosya içeriğinin okunup okunmayacağı (false: atlanır, bellek kullanılmaz). */
  wantContent(path: string, size: number): boolean;
  onEntry(entry: TarEntry): Promise<void> | void;
}

export async function readTar(source: AsyncIterable<Buffer>, cb: TarCallbacks): Promise<void> {
  const r = new ByteReader(source[Symbol.asyncIterator]());
  let longName: string | null = null;
  let pax: Record<string, string> = {};
  for (;;) {
    const header = await r.read(512);
    if (!header) return; // bazı üreticiler bitiş bloklarını yazmaz
    if (header.every((x) => x === 0)) return;
    if (!checksumOk(header)) throw new TarError("tar: başlık sağlaması hatalı (arşiv bozuk ya da tar değil)");

    const type = String.fromCharCode(header[156] || 0x30);
    let size = parseSize(header);
    const name = cstr(header, 0, 100);
    const magic = cstr(header, 257, 6);
    const prefix = magic.startsWith("ustar") ? cstr(header, 345, 155) : "";

    if (type === "x" || type === "g" || type === "L" || type === "K") {
      if (size > MAX_META) throw new TarError("tar: genişletilmiş başlık çok büyük");
      const body = await r.read(size);
      if (!body) throw new TarError("tar: arşiv kesilmiş");
      await r.skip(pad(size));
      if (type === "x") pax = { ...pax, ...parsePax(body) };
      else if (type === "g") cb.onGlobal?.(parsePax(body));
      else if (type === "L") longName = cstr(body, 0, body.length);
      continue;
    }

    const path = pax.path ?? longName ?? (prefix ? `${prefix}/${name}` : name);
    if (pax.size !== undefined) {
      const s = Number(pax.size);
      if (Number.isFinite(s) && s >= 0) size = s;
    }
    longName = null;
    pax = {};

    const isFile = type === "0" || type === "\0" || type === "7";
    if (isFile && cb.wantContent(path, size)) {
      const content = await r.read(size);
      if (!content) throw new TarError("tar: arşiv kesilmiş");
      await r.skip(pad(size));
      await cb.onEntry({ path, size, type: "file", content });
    } else {
      if (!(await r.skip(size + pad(size)))) throw new TarError("tar: arşiv kesilmiş");
      await cb.onEntry({ path, size, type: isFile ? "file" : "other" });
    }
  }
}
