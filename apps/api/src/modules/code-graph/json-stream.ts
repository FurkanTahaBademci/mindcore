/**
 * graphify graph.json (NetworkX node-link) için akış ayrıştırıcı. Bağımlılıksız.
 *
 * Dosyanın tamamı belleğe alınmaz: en üst nesnenin anahtarları okunur; `nodes`, `links`
 * (yeni NetworkX'te `edges`) dizilerinin her öğesi ayrı ayrı toplanıp JSON.parse edilir ve
 * geri çağrıya verilir. Diğer üst düzey değerler (graph, directed…) küçükse ayrıştırılır,
 * büyükse (ör. hyperedges) saklanmadan atlanır.
 *
 * Ayrıştırıcı yapıyı doğrular ama tam bir JSON doğrulayıcısı değildir: öğe metni JSON.parse'a
 * verildiği için öğelerin içi tam doğrulanır; üst düzey yapı (virgül/iki nokta) gevşek okunur.
 */

export interface NodeLinkHandlers {
  onMeta(key: string, value: unknown): void;
  onNode(node: Record<string, unknown>): void;
  onLink(link: Record<string, unknown>): void;
}

export class JsonStreamError extends Error {}

const enum S {
  ExpectRoot,
  ExpectKey,
  ExpectColon,
  ExpectValue,
  ArrayElem,
  Capture,
  Done,
}

const enum Target {
  Key,
  Meta,
  Element,
}

const ARRAY_KEYS: Record<string, "node" | "link"> = { nodes: "node", links: "link", edges: "link" };
const isWs = (c: number) => c === 0x20 || c === 0x0a || c === 0x0d || c === 0x09;

export class NodeLinkParser {
  private state = S.ExpectRoot;
  private key = "";
  private arrayKind: "node" | "link" | null = null;
  // Yakalanan değer
  private target = Target.Key;
  private parts: string[] = [];
  private captured = 0;
  private depth = 0;
  private inString = false;
  private escape = false;
  private scalar = false;
  private discard = false;

  constructor(
    private readonly h: NodeLinkHandlers,
    /** Tek bir öğe/meta değeri için en fazla karakter (dev tek düğüm belleği şişirmesin). */
    private readonly maxValueChars = 4 * 1024 * 1024,
  ) {}

  push(text: string): void {
    let i = 0;
    const n = text.length;
    while (i < n) {
      switch (this.state) {
        case S.ExpectRoot: {
          const c = text.charCodeAt(i);
          if (isWs(c) || c === 0xfeff) {
            i++;
            break;
          }
          if (c !== 0x7b /* { */) throw new JsonStreamError("graph.json bir JSON nesnesiyle başlamalı");
          this.state = S.ExpectKey;
          i++;
          break;
        }
        case S.ExpectKey: {
          const c = text.charCodeAt(i);
          if (isWs(c) || c === 0x2c /* , */) {
            i++;
            break;
          }
          if (c === 0x7d /* } */) {
            this.state = S.Done;
            i++;
            break;
          }
          if (c !== 0x22 /* " */) throw new JsonStreamError("graph.json: anahtar bekleniyordu");
          this.beginCapture(Target.Key, false);
          break;
        }
        case S.ExpectColon: {
          const c = text.charCodeAt(i);
          if (isWs(c)) {
            i++;
            break;
          }
          if (c !== 0x3a /* : */) throw new JsonStreamError("graph.json: ':' bekleniyordu");
          this.state = S.ExpectValue;
          i++;
          break;
        }
        case S.ExpectValue: {
          const c = text.charCodeAt(i);
          if (isWs(c)) {
            i++;
            break;
          }
          const kind = ARRAY_KEYS[this.key];
          if (kind && c === 0x5b /* [ */) {
            this.arrayKind = kind;
            this.state = S.ArrayElem;
            i++;
            break;
          }
          this.beginCapture(Target.Meta, false);
          break;
        }
        case S.ArrayElem: {
          const c = text.charCodeAt(i);
          if (isWs(c) || c === 0x2c) {
            i++;
            break;
          }
          if (c === 0x5d /* ] */) {
            this.arrayKind = null;
            this.state = S.ExpectKey;
            i++;
            break;
          }
          this.beginCapture(Target.Element, false);
          break;
        }
        case S.Capture:
          i = this.capture(text, i);
          break;
        case S.Done: {
          const c = text.charCodeAt(i);
          if (!isWs(c)) throw new JsonStreamError("graph.json: kök nesneden sonra fazladan veri");
          i++;
          break;
        }
      }
    }
  }

  end(): void {
    if (this.state === S.Capture && this.scalar && this.depth === 0) this.finishCapture();
    if (this.state !== S.Done) throw new JsonStreamError("graph.json eksik ya da kesilmiş (kök nesne kapanmadı)");
  }

  private beginCapture(target: Target, discard: boolean) {
    this.state = S.Capture;
    this.target = target;
    this.parts = [];
    this.captured = 0;
    this.depth = 0;
    this.inString = false;
    this.escape = false;
    this.scalar = false;
    this.discard = discard;
  }

  /** Bir JSON değerinin sonunu bulur; bulursa işler ve kaldığı konumu döndürür. */
  private capture(text: string, start: number): number {
    let i = start;
    const n = text.length;
    // İlk karakter: değer türü.
    if (this.captured === 0 && this.parts.length === 0 && !this.inString && this.depth === 0 && !this.scalar) {
      const c = text.charCodeAt(i);
      if (c === 0x22) {
        this.inString = true;
        i++;
      } else if (c === 0x7b || c === 0x5b) {
        this.depth = 1;
        i++;
      } else {
        this.scalar = true;
      }
    }
    for (; i < n; i++) {
      const c = text.charCodeAt(i);
      if (this.inString) {
        if (this.escape) this.escape = false;
        else if (c === 0x5c /* \ */) this.escape = true;
        else if (c === 0x22) {
          this.inString = false;
          if (this.depth === 0) {
            this.append(text, start, i + 1);
            this.finishCapture();
            return i + 1;
          }
        }
        continue;
      }
      if (this.scalar) {
        if (c === 0x2c || c === 0x7d || c === 0x5d || isWs(c)) {
          this.append(text, start, i);
          this.finishCapture();
          return i;
        }
        continue;
      }
      if (c === 0x22) this.inString = true;
      else if (c === 0x7b || c === 0x5b) this.depth++;
      else if (c === 0x7d || c === 0x5d) {
        this.depth--;
        if (this.depth === 0) {
          this.append(text, start, i + 1);
          this.finishCapture();
          return i + 1;
        }
      }
    }
    this.append(text, start, n);
    return n;
  }

  private append(text: string, from: number, to: number) {
    if (to <= from) return;
    this.captured += to - from;
    if (this.captured > this.maxValueChars) {
      if (this.target !== Target.Meta) {
        throw new JsonStreamError(`graph.json: tek bir öğe ${this.maxValueChars} karakter sınırını aşıyor`);
      }
      // Büyük meta değeri (ör. hyperedges) saklanmadan atlanır.
      this.discard = true;
      this.parts = [];
      return;
    }
    if (!this.discard) this.parts.push(from === 0 && to === text.length ? text : text.slice(from, to));
  }

  private finishCapture() {
    const raw = this.discard ? null : this.parts.join("");
    this.parts = [];
    switch (this.target) {
      case Target.Key:
        this.key = JSON.parse(raw!) as string;
        this.state = S.ExpectColon;
        return;
      case Target.Meta:
        if (raw !== null) this.h.onMeta(this.key, parseOrThrow(raw));
        this.state = S.ExpectKey;
        return;
      case Target.Element: {
        const value = parseOrThrow(raw!);
        if (value !== null && typeof value === "object" && !Array.isArray(value)) {
          if (this.arrayKind === "node") this.h.onNode(value as Record<string, unknown>);
          else this.h.onLink(value as Record<string, unknown>);
        }
        this.state = S.ArrayElem;
        return;
      }
    }
  }
}

function parseOrThrow(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new JsonStreamError(`graph.json geçersiz JSON: ${(err as Error).message}`);
  }
}
