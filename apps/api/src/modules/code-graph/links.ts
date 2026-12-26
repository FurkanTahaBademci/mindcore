import * as repo from "@mindcore/db";
import type { Db } from "@mindcore/db";

/**
 * Hafıza ↔ kod bağları (docs/CODE-GRAPH.md "Hafıza bağlantıları"). Bağlar node_key ile tutulur
 * (dosya yolu ya da "yol#sembol"), snapshot değişince korunur. Kaynaklar:
 *  - hafızanın filePath alanı (file_path),
 *  - içerikte geçen dosya yolları (path_mention; yalın dosya adı yalnızca tekil eşleşirse),
 *  - grafikte bulunan, kod tanımlayıcısına benzeyen sembol adları (symbol; ad en fazla 3 düğüme
 *    uyuyorsa — genel adlar bağlanmaz).
 */

interface LinkIndex {
  files: Set<string>;
  /** küçük harfli dosya adı → yollar */
  byBase: Map<string, string[]>;
  symbols: Map<string, string[]>;
}

const MAX_LINKS_PER_MEMORY = 20;
const cache = new Map<string, Promise<LinkIndex>>();

function loadIndex(db: Db, snapshotId: string): Promise<LinkIndex> {
  let p = cache.get(snapshotId);
  if (!p) {
    p = repo.loadLinkIndex(db, snapshotId).then(({ files, symbols }) => {
      const byBase = new Map<string, string[]>();
      for (const f of files) {
        const base = f.slice(f.lastIndexOf("/") + 1).toLowerCase();
        const list = byBase.get(base);
        if (list) list.push(f);
        else byBase.set(base, [f]);
      }
      return { files: new Set(files), byBase, symbols };
    });
    p.catch(() => cache.delete(snapshotId));
    cache.set(snapshotId, p);
    // En son birkaç snapshot'ın indeksi tutulur.
    while (cache.size > 8) cache.delete(cache.keys().next().value!);
  }
  return p;
}

const PATH_TOKEN = /(?:[\w.@-]+[\\/])*[\w.@-]+\.[A-Za-z0-9]{1,10}\b/g;
const IDENT_TOKEN = /\b[A-Za-z_][A-Za-z0-9_]{3,79}\b/g;
/** Kod tanımlayıcısına benziyor mu (camelCase/PascalCase ya da alt çizgili)? Düz kelimeler bağlanmaz. */
const looksLikeCode = (t: string) => /[a-z][A-Z]/.test(t) || (t.includes("_") && t.length >= 5 && /[A-Za-z]/.test(t));

function resolvePath(index: LinkIndex, raw: string): string | null {
  const p = raw.replace(/\\/g, "/").replace(/^\.?\//, "");
  if (index.files.has(p)) return p;
  const base = p.slice(p.lastIndexOf("/") + 1).toLowerCase();
  const candidates = (index.byBase.get(base) ?? []).filter(
    (f) => f.toLowerCase() === p.toLowerCase() || f.toLowerCase().endsWith("/" + p.toLowerCase()),
  );
  return candidates.length === 1 ? candidates[0]! : null;
}

export function computeLinks(
  index: LinkIndex,
  m: { id: string; title: string | null; content: string; filePath: string | null },
): Array<{ memoryId: string; nodeKey: string; kind: "file_path" | "path_mention" | "symbol" }> {
  const out = new Map<string, "file_path" | "path_mention" | "symbol">();
  if (m.filePath) {
    const p = resolvePath(index, m.filePath);
    if (p) out.set(p, "file_path");
  }
  const text = `${m.title ?? ""}\n${m.content}`;
  for (const tok of text.match(PATH_TOKEN) ?? []) {
    if (out.size >= MAX_LINKS_PER_MEMORY) break;
    const p = resolvePath(index, tok);
    if (p && !out.has(p)) out.set(p, "path_mention");
  }
  for (const tok of new Set(text.match(IDENT_TOKEN) ?? [])) {
    if (out.size >= MAX_LINKS_PER_MEMORY) break;
    if (!looksLikeCode(tok)) continue;
    for (const key of index.symbols.get(tok) ?? []) {
      if (out.size >= MAX_LINKS_PER_MEMORY) break;
      if (!out.has(key)) out.set(key, "symbol");
    }
  }
  return [...out].map(([nodeKey, kind]) => ({ memoryId: m.id, nodeKey, kind }));
}

/**
 * Projenin hafızalarını bir grafiğe bağlar. memoryIds verilirse yalnızca onlar (yeni kayıt);
 * verilmezse projedeki tüm hafızalar (yükleme sonrası). Bağ yalnız node_key taşır; okurken hem
 * grafiğin hem hafızanın görünürlüğü ayrıca denetlenir.
 */
export async function linkMemoriesToCode(
  db: Db,
  projectId: string,
  snapshotId: string,
  memoryIds?: string[],
): Promise<number> {
  const index = await loadIndex(db, snapshotId);
  let total = 0;
  let afterId: string | undefined;
  for (;;) {
    const page = await repo.listProjectMemoriesForLinking(db, projectId, { ids: memoryIds, afterId, limit: 200 });
    if (page.length === 0) break;
    const links = page.flatMap((m) => computeLinks(index, m));
    total += await repo.insertMemoryCodeLinks(db, projectId, links);
    afterId = page.at(-1)!.id;
    if (page.length < 200) break;
  }
  return total;
}

/**
 * Yeni kaydedilen hafızalar için (memory servisinden çağrılır). Ateşle-unut: kayıt yanıtını
 * geciktirmez, hata kaydı engellemez.
 */
export function linkNewMemories(db: Db, projectId: string | null | undefined, memoryIds: string[]): void {
  if (!projectId || memoryIds.length === 0) return;
  void (async () => {
    // Her üyenin grafiği ayrı olabilir: kayıt hepsine bağlanır.
    for (const id of await repo.listActiveSnapshotIds(db, projectId)) await linkMemoriesToCode(db, projectId, id, memoryIds);
  })().catch(() => {});
}
