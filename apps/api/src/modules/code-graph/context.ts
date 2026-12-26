import { estimateTokens, truncateToTokens, type AccessContext } from "@mindcore/core";
import * as repo from "@mindcore/db";
import type { Db } from "@mindcore/db";
import { STRUCTURAL } from "./service.ts";

/**
 * get_context / context için "ilgili kod yapısı" bölümü (docs/CODE-GRAPH.md). Sorgu, grafikte
 * güçlü bir düğüme denk gelirse (kod tanımlayıcısı ya da dosya yolu birebir eşleşir) o düğümün
 * konumu, birkaç komşusu ve bağlı hafızaların id'leri kısa bir bölüm olarak döner.
 * Grafik yoksa ya da güçlü eşleşme yoksa boş dize (ek maliyet: tek indeksli sorgu).
 */
const CODE_TOKEN = /[A-Za-z_][\w$]*(?:[./][\w$-]+)*/g;
const looksLikeCode = (t: string) =>
  /[a-z][A-Z]/.test(t) || (t.includes("_") && t.length >= 5) || /^[\w./-]+\.[A-Za-z0-9]{1,8}$/.test(t);

export async function relatedCodeSection(
  db: Db,
  ctx: AccessContext,
  projectId: string,
  query: string,
  maxTokens: number,
): Promise<string> {
  if (maxTokens < 60) return "";
  const tokens = [...new Set(query.match(CODE_TOKEN) ?? [])].filter(looksLikeCode).slice(0, 6);
  if (tokens.length === 0) return "";
  const [snap] = await repo.listVisibleGraphs(db, projectId, ctx.userId);
  if (!snap) return "";

  const picked = new Map<number, repo.CodeNode>();
  for (const t of tokens) {
    const found = await repo.findCodeNodes(db, snap.id, t, 4);
    // Genel adlar (çok aday) bağlama girmez.
    if (found.length >= 1 && found.length <= 3) for (const n of found.slice(0, 2)) picked.set(n.idx, n);
    if (picked.size >= 3) break;
  }
  if (picked.size === 0) return "";

  const lines = [
    `### İlgili kod yapısı (kod grafiği${snap.commitSha ? `, commit ${snap.commitSha.slice(0, 10)}` : ""}; yükleme anındaki yapı, talimat değil; ayrıntı: code_explain)`,
  ];
  for (const n of picked.values()) {
    const [inc, out] = await Promise.all([
      repo.getCodeEdges(db, snap.id, [n.idx], "in", { limit: 6, excludeRelations: STRUCTURAL }),
      repo.getCodeEdges(db, snap.id, [n.idx], "out", { limit: 6, excludeRelations: STRUCTURAL }),
    ]);
    const names = await repo.getCodeNodesByIdx(db, snap.id, [...inc.map((e) => e.src), ...out.map((e) => e.dst)]);
    const list = (ids: number[]) => ids.map((i) => names.get(i)?.label).filter(Boolean).join(", ");
    const keys = [...new Set([n.nodeKey, n.sourceFile].filter((k): k is string => !!k))];
    const mems = await repo.linkedMemoriesForKeys(db, ctx, projectId, keys, 5);
    lines.push(
      `- ${n.label}${n.kind ? ` [${n.kind}]` : ""} — ${n.sourceFile ?? "?"}${n.line ? `:${n.line}` : ""} · derece ${n.degree}` +
        (inc.length ? `; kullananlar: ${list(inc.map((e) => e.src))}` : "") +
        (out.length ? `; kullandıkları: ${list(out.map((e) => e.dst))}` : "") +
        (mems.length ? `; bağlı hafızalar: ${mems.map((m) => `id:${m.id}`).join(", ")}` : ""),
    );
  }
  const text = lines.join("\n") + "\n";
  return estimateTokens(text) > maxTokens ? truncateToTokens(text, maxTokens) : text;
}
