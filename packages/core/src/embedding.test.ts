import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkText, fuseRankings } from "./embedding.ts";

test("chunkText kısa metni tek parça bırakır", () => {
  assert.deepEqual(chunkText("  merhaba   dünya "), ["merhaba dünya"]);
  assert.deepEqual(chunkText("   "), []);
});

test("chunkText uzun metni örtüşen ve sınırlı parçalara böler", () => {
  const words = Array.from({ length: 400 }, (_, i) => `kelime${i}`).join(" ");
  const chunks = chunkText(words, 200, 40, 5);
  assert.equal(chunks.length, 5);
  for (const c of chunks) assert.ok(c.length <= 200);
  // Örtüşme: ikinci parça, birincinin son kelimelerinden biriyle başlar
  const lastWordsOfFirst = chunks[0]!.split(" ").slice(-6);
  assert.ok(lastWordsOfFirst.includes(chunks[1]!.split(" ")[0]!));
});

test("fuseRankings iki listede de olanı öne alır", () => {
  const fused = fuseRankings({ keyword: ["a", "b", "c"], semantic: ["d", "b"] });
  assert.equal(fused[0]!.id, "b");
  assert.deepEqual(fused[0]!.sources, ["keyword", "semantic"]);
  assert.equal(fused.length, 4);
});
