import { test } from "node:test";
import assert from "node:assert/strict";
import { extractSearchTerms, toTsQueryText } from "./search-terms.ts";

test("extractSearchTerms etkisiz kelimeleri atar, uzun kelimeleri öneke keser", () => {
  assert.deepEqual(extractSearchTerms("Hangi veritabanını kullanıyoruz?"), [
    { text: "verit", prefix: true },
    { text: "kulla", prefix: true },
  ]);
  assert.deepEqual(extractSearchTerms("What is the API key?"), [
    { text: "api", prefix: false },
    { text: "key", prefix: false },
  ]);
  assert.deepEqual(extractSearchTerms("İZİN izin İzin"), [{ text: "izin", prefix: true }]);
});

test("extractSearchTerms yalnızca etkisiz kelimelerde boş döner", () => {
  assert.deepEqual(extractSearchTerms("ne nasıl ve bu mu?"), []);
  assert.deepEqual(extractSearchTerms("what is the"), []);
  assert.deepEqual(extractSearchTerms("!!! ''' &|()"), []);
});

test("toTsQueryText operatör ve tırnak sızdırmaz", () => {
  const text = toTsQueryText(extractSearchTerms("x'b & c|d !e (f) g:* \\h src/app.ts"));
  assert.equal(text, "'x' | 'b' | 'c' | 'd' | 'e' | 'f' | 'g' | 'h' | 'src/app.ts'");
  for (const t of extractSearchTerms("x'); DROP TABLE memories; --'\"\\")) {
    assert.match(t.text, /^[\p{L}\p{N}._/-]+$/u);
  }
});
