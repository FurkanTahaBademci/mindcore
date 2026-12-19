/**
 * Kelime araması (FTS) testleri ve küçük ölçüm. Bellek içi PGlite kullanır (Docker gerekmez);
 * TEST_DATABASE_URL verilirse o (boş) veritabanı kullanılır.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { AccessContext } from "@mindcore/core";
import { createPool, type Db } from "../pool.ts";
import { migrate } from "../migrate.ts";
import { startLiteServer } from "../lite-server.ts";
import { createUser, loadAccessContext } from "./users.ts";
import { createOrg, upsertOrgMember } from "./orgs.ts";
import { insertMemories, searchMemories, VISIBLE, visibilityParams, type NewMemory } from "./memories.ts";

let db: Db;
let stopLite: (() => Promise<void>) | undefined;
let orgId = "";
const users: Record<"ali" | "ayse" | "mehmet", { id: string; ctx: AccessContext }> = {
  ali: { id: "", ctx: null! },
  ayse: { id: "", ctx: null! },
  mehmet: { id: "", ctx: null! },
};

/** Ölçüm verisi: geliştirici tarafından yazılmış 8 kayıt. */
const FIXTURE: { key: string; title: string; content: string }[] = [
  { key: "db", title: "Veritabanı kararı", content: "Veritabanı olarak PostgreSQL seçildi; vektör araması için pgvector eklentisi kullanılıyor." },
  { key: "auth", title: "Kimlik doğrulama", content: "Web paneli oturum çerezi kullanıyor, eklentiler ise mc_ önekli API anahtarlarıyla giriş yapıyor. Anahtarların yalnızca SHA-256 özeti saklanır." },
  { key: "theme", title: "Arayüz teması", content: "Panel açık ve koyu tema destekliyor; renk paleti CSS değişkenleriyle tanımlandı." },
  { key: "deploy", title: "Yayın süreci", content: "Sunucuya yayın Docker imajıyla yapılıyor; ana dala push sonrası CI testleri çalışır." },
  { key: "tests", title: "Test stratejisi", content: "Entegrasyon testleri Docker gerektirmeden PGlite ile bellek içinde çalışır." },
  { key: "embed", title: "Embedding model choice", content: "We chose paraphrase-multilingual-MiniLM because it separated relevant and irrelevant memories best on Turkish questions." },
  { key: "rate", title: "Rate limiting", content: "Rate limits are not implemented yet; per-organization quotas are planned for phase 3." },
  { key: "redact", title: "Gizli bilgi maskeleme", content: "Kayıtlardaki API anahtarları ve parolalar saklanmadan önce maskelenir." },
];

/** 10 doğal dil sorusu ve beklenen kayıt. Bazıları yalnızca eş anlamlıyla bağlanır (kelime aramasının sınırı). */
const QUESTIONS: { q: string; expect: string }[] = [
  { q: "Hangi veritabanını kullanıyoruz?", expect: "db" },
  { q: "Panele nasıl giriş yapılıyor?", expect: "auth" },
  { q: "Koyu tema var mı?", expect: "theme" },
  { q: "Uygulamayı sunucuya nasıl yayınlıyoruz?", expect: "deploy" },
  { q: "Testler için Docker gerekiyor mu?", expect: "tests" },
  { q: "Which embedding model did we pick and why?", expect: "embed" },
  { q: "Do we have rate limiting?", expect: "rate" },
  { q: "Şifreler nasıl gizleniyor?", expect: "redact" },
  { q: "How are API keys stored?", expect: "auth" },
  { q: "Anahtarlar veritabanında nasıl saklanıyor?", expect: "auth" },
];
const OFF_TOPIC = ["Kahve makinesi yine bozuldu", "What is the weather like in Paris?"];

const idToKey = new Map<string, string>();

function memory(m: { title: string; content: string }, ownerUserId: string, scope: NewMemory["scope"] = "org", ref?: string): NewMemory {
  return {
    orgId,
    ownerUserId,
    projectId: null,
    teamId: null,
    sessionId: null,
    scope,
    kind: "note",
    sourcePlatform: "test",
    sourceRef: ref ?? m.title,
    title: m.title,
    content: m.content,
    contentHash: m.title,
    filePath: null,
    tags: [],
    metadata: {},
    tokenCount: 10,
    occurredAt: new Date("2026-12-01T00:00:00Z"),
  };
}

before(async () => {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    // Windows'ta bazı port aralıkları ayrılmış olabilir (EACCES); birkaç rastgele port dene.
    for (let attempt = 0; !url; attempt++) {
      try {
        const lite = await startLiteServer({ port: 55000 + Math.floor(Math.random() * 5000) });
        url = lite.url;
        stopLite = lite.stop;
      } catch (err) {
        if (attempt >= 4) throw err;
      }
    }
  }
  db = createPool(url, 1);
  await migrate(db, () => {});
  for (const name of ["ali", "ayse", "mehmet"] as const) {
    users[name].id = (await createUser(db, `${name}@fts.test`, name)).id;
  }
  orgId = (await createOrg(db, users.ali.id, "FTS", `fts-${Date.now()}`)).id;
  await upsertOrgMember(db, orgId, users.ayse.id, "member");
  for (const name of ["ali", "ayse", "mehmet"] as const) users[name].ctx = await loadAccessContext(db, users[name].id);

  const { inserted } = await insertMemories(db, FIXTURE.map((m) => memory(m, users.ali.id)));
  inserted.forEach((id, i) => idToKey.set(id, FIXTURE[i]!.key));
});

after(async () => {
  await db?.end();
  await stopLite?.();
});

const search = (who: keyof typeof users, query: string, limit = 5) =>
  searchMemories(db, users[who].ctx, { query, orgId, limit });

/** Eski davranış (karşılaştırma için): tüm terimler AND, önek yok. */
async function legacySearch(query: string, limit = 5): Promise<string[]> {
  const { rows } = await db.query(
    `SELECT m.id FROM memories m, websearch_to_tsquery('simple', $4) q
      WHERE ${VISIBLE} AND m.tsv @@ q ORDER BY ts_rank_cd(m.tsv, q) DESC LIMIT $5`,
    [...visibilityParams(users.ali.ctx, orgId), query, limit],
  );
  return rows.map((r) => r.id);
}

function score(rankings: { ids: string[]; expect: string }[]) {
  let top1 = 0, top3 = 0, mrr = 0, empty = 0;
  for (const { ids, expect } of rankings) {
    const pos = ids.findIndex((id) => idToKey.get(id) === expect);
    if (ids.length === 0) empty++;
    if (pos === 0) top1++;
    if (pos >= 0 && pos < 3) top3++;
    if (pos >= 0) mrr += 1 / (pos + 1);
  }
  return { top1, top3, mrr: Number((mrr / rankings.length).toFixed(2)), empty };
}

describe("kelime araması", () => {
  test("doğal dil soruları (TR/EN) sonuç döndürür", async () => {
    const db1 = await search("ali", "Hangi veritabanını kullanıyoruz?");
    assert.equal(idToKey.get(db1[0]!.id), "db", JSON.stringify(db1.map((h) => h.title)));
    const theme = await search("ali", "Koyu tema var mı?");
    assert.equal(idToKey.get(theme[0]!.id), "theme");
    const rate = await search("ali", "Do we have rate limiting?");
    assert.equal(idToKey.get(rate[0]!.id), "rate");
    // Eski AND sorgusu bunları bulamıyordu
    assert.deepEqual(await legacySearch("Hangi veritabanını kullanıyoruz?"), []);
    assert.deepEqual(await legacySearch("Do we have rate limiting?"), []);
  });

  test("daha çok terim eşleşen kayıt üstte", async () => {
    const hits = await search("ali", "docker testleri pglite");
    assert.equal(idToKey.get(hits[0]!.id), "tests");
    assert.ok(hits.some((h) => idToKey.get(h.id) === "deploy"), "tek terim eşleşen de gelir (OR)");
  });

  test("yalnızca etkisiz kelimelerden oluşan sorgu boş döner", async () => {
    assert.deepEqual(await search("ali", "ne nasıl ve bu mu?"), []);
    assert.deepEqual(await search("ali", "what is the"), []);
    assert.deepEqual(await search("ali", "   "), []);
  });

  test("özel karakterler hata vermez", async () => {
    for (const q of [
      "'", "''", '"', "\\", "&", "|", "!", ":", ":*", "()", "(", ")", "<->", "a & b | !c", "'veritabanı'",
      "foo:* | bar", "pgvector)) OR ((1=1", "'; DROP TABLE memories; --", "!!!veritabanı!!!", "src/app.ts", "-", "...",
    ]) {
      await assert.doesNotReject(search("ali", q), q);
    }
    const hits = await search("ali", "!!!veritabanı!!! & (pgvector)");
    assert.equal(idToKey.get(hits[0]!.id), "db");
  });

  test("görünürlük kuralları değişmez", async () => {
    await insertMemories(db, [
      memory({ title: "Kişisel", content: "Ali'nin kişisel zeplin notu" }, users.ali.id, "personal", "p1"),
    ]);
    const q = "zeplin hakkında ne biliyoruz?";
    assert.equal((await search("ali", q)).length, 1);
    assert.deepEqual(await search("ayse", q), []);
    assert.deepEqual(await searchMemories(db, users.mehmet.ctx, { query: q, limit: 5 }), []);
    // Org kaydını üye görür, üye olmayan görmez
    assert.ok((await search("ayse", "koyu tema")).length > 0);
    assert.deepEqual(await searchMemories(db, users.mehmet.ctx, { query: "koyu tema", limit: 5 }), []);
  });

  test("ölçüm: 8 kayıt, 10 soru (küçük, geliştirici yazımı)", async (t) => {
    const before = score(await Promise.all(QUESTIONS.map(async ({ q, expect }) => ({ ids: await legacySearch(q), expect }))));
    const after = score(
      await Promise.all(QUESTIONS.map(async ({ q, expect }) => ({ ids: (await search("ali", q)).map((h) => h.id), expect }))),
    );
    let offTopic = 0;
    for (const q of OFF_TOPIC) offTopic += (await search("ali", q)).length;
    t.diagnostic(`önce: ${JSON.stringify(before)}`);
    t.diagnostic(`sonra: ${JSON.stringify(after)} konu dışı sonuç: ${offTopic}`);
    assert.equal(before.top1, 0);
    assert.ok(after.top1 >= 7, JSON.stringify(after));
    assert.ok(after.mrr >= 0.75, JSON.stringify(after));
    assert.equal(offTopic, 0);
  });
});

