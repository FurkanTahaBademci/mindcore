import { test } from "node:test";
import assert from "node:assert/strict";
import { CONTEXT_PREAMBLE, excerpt, packContext, type PackableItem } from "./context-pack.ts";
import { chunkContentOffset, chunkSpans, CHUNKER } from "./embedding.ts";
import { extractSearchTerms, matchTerms } from "./search-terms.ts";
import { estimateTokens } from "./tokens.ts";

const item = (id: string, kind: string, content: string, extra: Partial<PackableItem> = {}): PackableItem => ({
  id,
  kind,
  title: `başlık ${id}`,
  content,
  filePath: null,
  createdAt: new Date("2026-01-01"),
  ...extra,
});

test("packContext: tek uzun kayıt bütçeyi yiyemez (kayıt başına en fazla bütçe/4)", () => {
  const long = item("uzun", "message", "lorem ipsum ".repeat(1500)); // ≈ 4500 token
  const short = item("karar", "decision", "Postgres seçildi.");
  const packed = packContext([long, short], 2000);
  assert.deepEqual(packed.includedIds, ["uzun", "karar"]);
  assert.ok(packed.usedTokens <= 2000);
  const longBlock = packed.text.split("### ").find((b) => b.includes("id:uzun"))!;
  assert.ok(estimateTokens(longBlock) <= 500 + 40, `uzun blok ${estimateTokens(longBlock)} token`);
  assert.ok(packed.text.includes("Postgres seçildi."));
});

test("packContext: uzun kayıtta alıntı odak konumundan alınır", () => {
  const content = "giriş ".repeat(600) + "ÖNEMLİ_KARAR burada " + "son ".repeat(600);
  const focus = content.indexOf("ÖNEMLİ_KARAR");
  const withFocus = packContext([item("a", "message", content, { focus })], 800);
  const head = packContext([item("a", "message", content)], 800);
  assert.ok(withFocus.text.includes("ÖNEMLİ_KARAR"));
  assert.ok(!head.text.includes("ÖNEMLİ_KARAR"));
  assert.ok(withFocus.text.includes("…"));
});

test("packContext: önsöz, gruplama ve birebir tekrarların atlanması", () => {
  const items = [
    item("m2", "message", "ikinci mesaj", { sessionId: "s1", occurredAt: new Date("2026-01-02") }),
    item("d1", "decision", "karar metni"),
    item("m1", "message", "birinci mesaj", { sessionId: "s1", occurredAt: new Date("2026-01-01") }),
    item("d2", "decision", "karar metni"), // aynı içerik
    item("n1", "note", "not metni", { projectName: "mindcore", author: "Ali", scope: "org" }),
  ];
  const packed = packContext(items, 2000);
  assert.ok(packed.text.startsWith(CONTEXT_PREAMBLE));
  assert.equal(packed.duplicateCount, 1);
  assert.deepEqual(packed.includedIds, ["m2", "d1", "m1", "n1"]); // ilgi sırası
  const order = [...packed.text.matchAll(/id:(\w+)/g)].map((m) => m[1]);
  assert.deepEqual(order, ["d1", "n1", "m1", "m2"]); // önce kararlar/notlar, sonra oturum içinde kronolojik
  assert.match(packed.text, /### \[note\] başlık n1 · mindcore · Ali\/org · 2026-01-01 · id:n1/);
});

test("packContext: boş girdi boş metin", () => {
  assert.equal(packContext([], 1000).text, "");
});

test("excerpt kısa metne dokunmaz", () => {
  assert.equal(excerpt("kısa", 100, 0), "kısa");
});

test("chunkContentOffset: parça konumunu içerik konumuna çevirir", () => {
  const content = Array.from({ length: 200 }, (_, i) => `kelime${i}`).join("  \n ");
  const m = { title: "Başlık", filePath: "src/a.ts", content };
  const spans = chunkSpans(`${m.title}\n${m.filePath}\n${content}`);
  assert.ok(spans.length > 3);
  for (const i of [0, 2, spans.length - 1]) {
    const firstWord = spans[i]!.text.split(" ").find((w) => w.startsWith("kelime"))!;
    const off = chunkContentOffset(m, i);
    assert.ok(Math.abs(content.indexOf(firstWord) - off) < 40, `parça ${i}: ${off} vs ${content.indexOf(firstWord)}`);
  }
  assert.ok(chunkSpans("x ".repeat(5000)).every((s) => s.text.length <= CHUNKER.size));
});

test("matchTerms: farklı terim sayısı ve ilk eşleşme", () => {
  const terms = extractSearchTerms("Hangi veritabanını kullanıyoruz?");
  const r = matchTerms("Biz de Veritabanı olarak PostgreSQL kullanıyoruz", terms);
  assert.equal(r.count, 2);
  assert.equal(r.first, "Biz de ".length);
  assert.equal(matchTerms("alakasız metin", terms).count, 0);
});
