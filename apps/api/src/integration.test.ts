/**
 * Uçtan uca entegrasyon testi: gerçek PostgreSQL şeması + API + MCP + otomatik kayıt kancası.
 *
 * TEST_DATABASE_URL verilirse o veritabanı kullanılır (boş bir veritabanı olmalı);
 * verilmezse bellek içi PGlite başlatılır (Docker gerekmez).
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import {
  addOrgMember,
  createOAuthClient,
  createPool,
  createUser,
  insertApiKey,
  insertOAuthToken,
  migrate,
  upsertOAuthGrant,
  type Db,
} from "@mindcore/db";
import { startLiteServer } from "../../../packages/db/src/lite-server.ts";
import type { Embedder } from "@mindcore/core";
import { generateApiKey } from "./lib/api-keys.ts";
import { generateSecret, OAUTH_ACCESS_PREFIX } from "./lib/oauth-tokens.ts";
import { buildServer } from "./server.ts";
import { EmbeddingWorker } from "./modules/embeddings/worker.ts";

/**
 * Deterministik test modeli. İlk boyutlar kavram gruplarıdır: gerçek bir model gibi
 * farklı kelimelerle yazılmış aynı kavramı eşleştirir ("veritabanı" ~ "PostgreSQL").
 * Kalan 64 boyut kelimelerin özetidir (zayıf sinyal), böylece kavramsız metinler
 * birbirinin aynısı olmaz.
 */
const HASH_DIMS = 64;
const wordDim = (w: string) => [...w].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % HASH_DIMS;
const CONCEPTS = [
  ["veritabanı", "database", "postgresql", "postgres", "sql"],
  ["kimlik", "auth", "login", "giriş", "anahtar"],
  ["renk", "color", "css", "tasarım", "arayüz"],
  ["yayın", "deploy", "kubernetes", "sunucu"],
];
let failEmbeddings = false;
const testEmbedder: Embedder = {
  id: "test:concepts",
  minSimilarity: 0.5,
  async embed(texts) {
    if (failEmbeddings) throw new Error("sağlayıcı erişilemiyor");
    return texts.map((t) => {
      const lower = t.toLocaleLowerCase("tr");
      const v = [...CONCEPTS.map((words) => words.filter((w) => lower.includes(w)).length), ...Array(HASH_DIMS).fill(0)];
      for (const word of lower.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) v[CONCEPTS.length + wordDim(word)] += 0.25;
      const len = Math.hypot(...v) || 1;
      return v.map((x) => x / len);
    });
  },
};

let db: Db;
let app: FastifyInstance;
let worker: EmbeddingWorker;
let stopLite: (() => Promise<void>) | undefined;

const keys: Record<"ali" | "ayse" | "mehmet", string> = { ali: "", ayse: "", mehmet: "" };
const ids: Record<string, string> = {};

async function call(who: keyof typeof keys | null, method: "GET" | "POST" | "DELETE", url: string, body?: unknown) {
  const res = await app.inject({
    method,
    url,
    headers: who ? { authorization: `Bearer ${keys[who]}` } : {},
    ...(body !== undefined ? { payload: body as object } : {}),
  });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
}

async function mcp(who: keyof typeof keys, method: string, params: unknown) {
  const res = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${keys[who]}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    payload: { jsonrpc: "2.0", id: 1, method, params },
  });
  assert.equal(res.statusCode, 200, res.body);
  return JSON.parse(res.body);
}

async function newUser(name: "ali" | "ayse" | "mehmet") {
  const user = await createUser(db, `${name}@ornek.com`, name);
  const key = generateApiKey();
  await insertApiKey(db, user.id, "test", key.prefix, key.hash);
  keys[name] = key.plaintext;
  ids[name] = user.id;
}

before(async () => {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    const lite = await startLiteServer({ port: 55000 + Math.floor(Math.random() * 5000) });
    url = lite.url;
    stopLite = lite.stop;
  }
  db = createPool(url, 1);
  await migrate(db, () => {});
  const silent = { info() {}, warn() {}, error() {} };
  worker = new EmbeddingWorker(db, testEmbedder, silent, { batchSize: 3 });
  app = await buildServer({
    db,
    config: {
      host: "127.0.0.1",
      port: 0,
      logLevel: "silent",
      databaseUrl: url,
      defaultTokenBudget: 2000,
      embedding: { provider: "none", model: "test", baseUrl: "", worker: true },
      publicUrl: "http://panel.test",
      sessionCookieSecure: true,
      trustProxy: false,
    },
    embedder: testEmbedder,
    onMemoriesAdded: () => worker.kick(),
  });
  await newUser("ali");
  await newUser("ayse");
  await newUser("mehmet");
});

after(async () => {
  await worker?.stop();
  await app?.close();
  await db?.end();
  await stopLite?.();
});

describe("kimlik ve çok kullanıcılı yapı", () => {
  test("anahtarsız istek 401", async () => {
    assert.equal((await call(null, "GET", "/v1/me")).status, 401);
    const bad = await app.inject({ method: "GET", url: "/v1/me", headers: { authorization: "Bearer mc_yanlis" } });
    assert.equal(bad.statusCode, 401);
  });

  test("org, üye, ekip ve proje kurulumu", async () => {
    const org = await call("ali", "POST", "/v1/orgs", { name: "Acme", slug: "acme" });
    assert.equal(org.status, 201);
    ids.org = org.body.id;

    // Aynı slug ikinci kez → 409
    assert.equal((await call("ali", "POST", "/v1/orgs", { name: "X", slug: "acme" })).status, 409);

    // Üye olmayan Mehmet üye ekleyemez
    assert.equal(
      (await call("mehmet", "POST", `/v1/orgs/${ids.org}/members`, { email: "mehmet@ornek.com" })).status,
      403,
    );
    // Davet yalnızca web oturumuyla açılır (kabul akışı: team-management.test.ts)
    const byKey = await call("ali", "POST", `/v1/orgs/${ids.org}/members`, { email: "ayse@ornek.com" });
    assert.equal(byKey.status, 403);
    assert.equal(byKey.body.error, "session_required");
    assert.equal(await addOrgMember(db, ids.org!, ids.ayse!, "member"), true);

    // Sıradan üye (Ayşe) ekip oluşturamaz
    assert.equal((await call("ayse", "POST", "/v1/teams", { orgId: ids.org, name: "Backend" })).status, 403);
    const team = await call("ali", "POST", "/v1/teams", { orgId: ids.org, name: "Backend" });
    assert.equal(team.status, 201);
    ids.team = team.body.id;
    assert.equal(
      (await call("ali", "POST", `/v1/teams/${ids.team}/members`, { userId: ids.ayse })).status,
      200,
    );
    // Org üyesi olmayan kişi ekibe eklenemez
    assert.equal(
      (await call("ali", "POST", `/v1/teams/${ids.team}/members`, { userId: ids.mehmet })).status,
      400,
    );

    const project = await call("ali", "POST", "/v1/projects", {
      orgId: ids.org,
      teamId: ids.team,
      name: "Mindcore",
      slug: "mindcore",
    });
    assert.equal(project.status, 201);
    ids.project = project.body.id;

    const me = await call("ayse", "GET", "/v1/me");
    assert.equal(me.body.orgs.length, 1);
    assert.equal(me.body.teams[0].id, ids.team);

    // Mehmet projeyi göremez (varlığı da açığa çıkmaz)
    assert.equal((await call("mehmet", "GET", `/v1/projects/${ids.project}`)).status, 404);
  });
});

describe("hafıza", () => {
  test("kayıt: kapsamlar, maskeleme, tekilleştirme", async () => {
    const batch = {
      orgId: ids.org,
      projectId: ids.project,
      platform: "claude-code",
      session: { externalId: "sess-1" },
      items: [
        { kind: "decision", scope: "personal", title: "Kişisel not", content: "Ali kendi deneyi: redis önbellek fikri", sourceRef: "m1" },
        { kind: "decision", scope: "team", title: "Veritabanı kararı", content: "Ekip kararı: PostgreSQL ve pgvector kullanılacak", sourceRef: "m2" },
        { kind: "note", scope: "org", title: "Kodlama standardı", content: "Org standardı: TypeScript strict mod, veritabanı erişimi repository katmanından", sourceRef: "m3" },
        { kind: "code", scope: "personal", content: "const key = 'sk-ant-abcdefghijklmnopqrstuvwxyz0123456789'; // veritabanı", sourceRef: "m4" },
      ],
    };
    const res = await call("ali", "POST", "/v1/memories/batch", batch);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.inserted, 4);
    assert.equal(res.body.redactions, 1);

    // Aynı kaynak tekrar gönderilince yazılmaz
    const again = await call("ali", "POST", "/v1/memories/batch", batch);
    assert.equal(again.body.inserted, 0);
    assert.equal(again.body.skipped, 4);

    // Ekip kapsamına teamId verilmezse projenin ekibi kullanıldı
    const team = await call("ali", "POST", "/v1/memories/search", { query: "pgvector" });
    assert.equal(team.body[0].scope, "team");

    // Gizli anahtar maskelenmiş saklandı
    const code = await call("ali", "POST", "/v1/memories/search", { query: "const", kinds: ["code"] });
    assert.equal(code.body.length, 1);
    const full = await call("ali", "GET", `/v1/memories/${code.body[0].id}`);
    assert.ok(full.body.content.includes("[REDACTED:api-key]"));
    assert.ok(!full.body.content.includes("abcdefghijklmnop"));
  });

  test("görünürlük: kişisel / ekip / org", async () => {
    const titles = async (who: "ali" | "ayse" | "mehmet") =>
      (await call(who, "POST", "/v1/memories/search", { query: "veritabanı OR redis OR standardı" })).body
        .map((h: { title: string | null; scope: string }) => h.scope)
        .sort();

    assert.deepEqual(await titles("ali"), ["org", "personal", "personal", "team"]);
    assert.deepEqual(await titles("ayse"), ["org", "team"]);
    assert.deepEqual(await titles("mehmet"), []);

    // Mehmet org filtresiyle arayamaz, kaydı id ile de okuyamaz
    assert.equal((await call("mehmet", "POST", "/v1/memories/search", { query: "x", orgId: ids.org })).status, 403);
    const aliHits = (await call("ali", "POST", "/v1/memories/search", { query: "redis" })).body;
    assert.equal((await call("ayse", "GET", `/v1/memories/${aliHits[0].id}`)).status, 404);
    assert.equal((await call("mehmet", "GET", `/v1/memories/${aliHits[0].id}`)).status, 404);
  });

  test("ekip kaydı yazma yetkisi", async () => {
    const res = await call("mehmet", "POST", "/v1/memories/batch", {
      orgId: ids.org,
      platform: "api",
      items: [{ kind: "note", scope: "team", teamId: ids.team, content: "izinsiz" }],
    });
    assert.equal(res.status, 403);
  });

  test("bağlam: token bütçesi ve ölçüm kaydı", async () => {
    // Bütçeyi zorlamak için uzun kayıtlar
    await call("ali", "POST", "/v1/memories/batch", {
      orgId: ids.org,
      projectId: ids.project,
      platform: "api",
      items: Array.from({ length: 5 }, (_, i) => ({
        kind: "conversation",
        scope: "org",
        title: `Uzun konuşma ${i}`,
        content: `mimari tartışması ${i} ` + "detay ".repeat(800),
      })),
    });
    const ctx = await call("ayse", "POST", "/v1/context", { query: "mimari", projectId: ids.project, tokenBudget: 500 });
    assert.equal(ctx.status, 200);
    assert.ok(ctx.body.usage.returnedTokens <= 510, JSON.stringify(ctx.body.usage));
    assert.ok(ctx.body.usage.candidateTokens > ctx.body.usage.returnedTokens);
    assert.ok(ctx.body.usage.projectTokens >= ctx.body.usage.candidateTokens);
    assert.ok(ctx.body.context.includes("mimari"));

    const stats = await call("ayse", "GET", "/v1/stats/retrieval");
    assert.equal(stats.body.requests, 1);
  });

  test("silme yalnızca sahibine açık", async () => {
    const hit = (await call("ali", "POST", "/v1/memories/search", { query: "standardı" })).body[0];
    assert.equal((await call("ayse", "DELETE", `/v1/memories/${hit.id}`)).status, 404);
    assert.equal((await call("ali", "DELETE", `/v1/memories/${hit.id}`)).status, 204);
    assert.equal((await call("ayse", "POST", "/v1/memories/search", { query: "standardı" })).body.length, 0);
  });
});

describe("anlamsal arama", () => {
  test("işçi kayıtları vektörleştirir", async () => {
    await worker.idle();
    const status = await call("ali", "GET", "/v1/embeddings/status");
    assert.equal(status.body.enabled, true);
    assert.equal(status.body.pending, 0, JSON.stringify(status.body));
    assert.equal(status.body.failed, 0);
    assert.ok(status.body.done > 0);
  });

  test("kelime eşleşmesi olmayan kaydı anlamca bulur", async () => {
    await call("ali", "POST", "/v1/memories/batch", {
      orgId: ids.org,
      projectId: ids.project,
      platform: "api",
      items: [
        { kind: "decision", scope: "org", title: "Depolama", content: "Postgres kullanmaya karar verdik, pgvector eklentisiyle" },
        { kind: "note", scope: "org", title: "Tema", content: "Arayüz renk paleti koyu mavi" },
      ],
    });
    await worker.idle();

    const query = { query: "hangi database", projectId: ids.project };
    const keyword = await call("ayse", "POST", "/v1/memories/search", { ...query, mode: "keyword" });
    assert.equal(keyword.body.length, 0, "kelime araması bulmamalı");

    const hybrid = await call("ayse", "POST", "/v1/memories/search", query);
    assert.equal(hybrid.status, 200);
    const depolama = hybrid.body.find((h: { title: string }) => h.title === "Depolama");
    assert.ok(depolama, JSON.stringify(hybrid.body));
    assert.deepEqual(depolama.matchedBy, ["semantic"]);
    assert.ok(depolama.similarity > 0.5);
    // Bulunan her şey veritabanıyla ilgili olmalı
    for (const h of hybrid.body) assert.match(`${h.title} ${h.snippet}`, /postgres|veritabanı|sql/i);
    // Eşik: alakasız "Tema" kaydı gelmez
    assert.ok(!hybrid.body.some((h: { title: string }) => h.title === "Tema"));
  });

  test("iki aramada da eşleşen kayıt öne çıkar", async () => {
    const res = await call("ayse", "POST", "/v1/memories/search", { query: "pgvector veritabanı" });
    assert.deepEqual(res.body[0].matchedBy, ["keyword", "semantic"]);
  });

  test("anlamsal arama da görünürlük kurallarına uyar", async () => {
    // Ali'nin kişisel "redis önbellek" kaydı veritabanı kavramı taşımıyor; kişisel veritabanı kaydı ekle
    await call("ali", "POST", "/v1/memories/batch", {
      orgId: ids.org,
      platform: "api",
      items: [{ kind: "note", scope: "personal", title: "Gizli", content: "kişisel postgresql şifre notu" }],
    });
    await worker.idle();
    const ayse = await call("ayse", "POST", "/v1/memories/search", { query: "database", mode: "semantic", limit: 50 });
    assert.ok(!ayse.body.some((h: { title: string }) => h.title === "Gizli"));
    const mehmet = await call("mehmet", "POST", "/v1/memories/search", { query: "database", mode: "semantic" });
    assert.deepEqual(mehmet.body, []);
    const ali = await call("ali", "POST", "/v1/memories/search", { query: "database", mode: "semantic", limit: 50 });
    assert.ok(ali.body.some((h: { title: string }) => h.title === "Gizli"));
  });

  test("sağlayıcı hata verirse arama kelimeye düşer, işçi sonra tekrar dener", async () => {
    failEmbeddings = true;
    try {
      const res = await call("ayse", "POST", "/v1/context", { query: "pgvector" });
      assert.equal(res.status, 200);
      assert.equal(res.body.mode, "keyword");
      assert.ok(res.body.context.includes("pgvector"));

      await call("ali", "POST", "/v1/memories/batch", {
        orgId: ids.org,
        platform: "api",
        items: [{ kind: "note", scope: "personal", content: "kubernetes deploy notu" }],
      });
      await worker.idle();
      const status = await call("ali", "GET", "/v1/embeddings/status");
      assert.equal(status.body.failed, 1);
    } finally {
      failEmbeddings = false;
    }
    // Geri çekilme süresi dolmuş gibi yap
    await db.query("UPDATE embedding_state SET updated_at = now() - interval '1 hour' WHERE error IS NOT NULL");
    worker.kick();
    await worker.idle();
    const status = await call("ali", "GET", "/v1/embeddings/status");
    assert.equal(status.body.failed, 0);
    assert.equal(status.body.pending, 0);
  });

  test("bağlam isteği arama modunu ölçüm tablosuna yazar", async () => {
    const res = await call("ayse", "POST", "/v1/context", { query: "hangi database" });
    assert.equal(res.body.mode, "hybrid");
    assert.ok(res.body.context.includes("Postgres"));
    const { rows } = await db.query("SELECT mode FROM retrieval_logs ORDER BY created_at DESC LIMIT 1");
    assert.equal(rows[0].mode, "hybrid");
  });
});

describe("MCP", () => {
  test("initialize, araç listesi ve çağrılar", async () => {
    const init = await mcp("ayse", "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    assert.equal(init.result.serverInfo.name, "mindcore");

    const tools = await mcp("ayse", "tools/list", {});
    const names = tools.result.tools.map((t: { name: string }) => t.name).sort();
    assert.deepEqual(names, [
      "add_comment", "capture_messages", "claim_task",
      // kod grafiği (mcp/code-tools.ts)
      "code_explain", "code_graph_status", "code_grep", "code_impact", "code_path", "code_read", "code_search",
      "create_project", "create_task", "get_context", "get_memory", "list_comments", "list_projects", "list_tasks",
      "prepare_graph_upload", "save_memory", "search_memory", "update_task",
    ]);

    const ctx = await mcp("ayse", "tools/call", { name: "get_context", arguments: { query: "pgvector" } });
    assert.ok(ctx.result.content[0].text.includes("PostgreSQL"), JSON.stringify(ctx));

    // Ayşe'nin tek org'u var → orgId vermeden kaydedebilir
    const saved = await mcp("ayse", "tools/call", {
      name: "save_memory",
      arguments: { kind: "decision", title: "MCP kaydı", content: "Fastify seçildi, hafif ve hızlı" },
    });
    assert.ok(!saved.result.isError, JSON.stringify(saved));
    assert.equal(JSON.parse(saved.result.content[0].text).saved.length, 1);

    // Ali bu kişisel kaydı göremez
    const aliSearch = await mcp("ali", "tools/call", { name: "search_memory", arguments: { query: "Fastify" } });
    assert.deepEqual(JSON.parse(aliSearch.result.content[0].text), []);
  });
});

describe("bağlam kalitesi", () => {
  test("konu dışı sorguda bağlam boş döner", async () => {
    const res = await call("ayse", "POST", "/v1/context", { query: "Kahve makinesi yine bozuldu" });
    assert.equal(res.status, 200);
    assert.equal(res.body.context, "");
    assert.equal(res.body.usage.returnedCount, 0);
    assert.equal(res.body.usage.filteredCount, res.body.usage.candidateCount);
  });

  test("aynı içerik aynı projeye ikinci kez yazılmaz (save_memory/batch)", async () => {
    const item = { kind: "decision", scope: "org", title: "Tekrar", content: "Tekrarlanan karar: kuyruk için pg-boss" };
    const batch = { orgId: ids.org, projectId: ids.project, platform: "api", items: [item, item] };
    const first = await call("ali", "POST", "/v1/memories/batch", batch);
    assert.equal(first.status, 201);
    assert.equal(first.body.inserted, 1);
    assert.equal(first.body.skipped, 1);
    const again = await call("ali", "POST", "/v1/memories/batch", { ...batch, items: [item] });
    assert.equal(again.body.inserted, 0);
    // Başka projede (projesiz) aynı içerik serbest
    const other = await call("ali", "POST", "/v1/memories/batch", { orgId: ids.org, platform: "api", items: [item] });
    assert.equal(other.body.inserted, 1);
  });

  test("gizli bilgi dosya yolu, etiket, metadata, oturum başlığı ve sorgu kaydında da maskelenir", async () => {
    const secret = "ghp_" + "a1B2c3D4e5".repeat(4);
    const res = await call("ali", "POST", "/v1/memories/batch", {
      orgId: ids.org,
      platform: "api",
      session: { externalId: "sess-secret", title: `oturum ${secret}` },
      items: [
        {
          kind: "note",
          scope: "personal",
          content: "maskeleme alanları notu",
          filePath: `/tmp/${secret}.txt`,
          tags: [secret],
          metadata: { env: { GITHUB_TOKEN: secret }, list: [secret] },
        },
      ],
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.redactions, 4);
    const { rows } = await db.query(
      `SELECT m.file_path, m.tags, m.metadata::text AS metadata, s.title
         FROM memories m JOIN sessions s ON s.id = m.session_id WHERE m.id = $1`,
      [res.body.ids[0]],
    );
    assert.ok(!JSON.stringify(rows[0]).includes(secret), JSON.stringify(rows[0]));

    await call("ali", "POST", "/v1/context", { query: `maskeleme ${secret}` });
    const log = await db.query("SELECT query FROM retrieval_logs ORDER BY created_at DESC LIMIT 1");
    assert.ok(!log.rows[0].query.includes(secret));
  });

  test("MCP: talimatlar, salt-okunur işaretleri, project parametresi, kullanım JSON'u modele gitmez", async () => {
    const init = await mcp("ayse", "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    assert.match(init.result.instructions, /get_context/);

    const tools = (await mcp("ayse", "tools/list", {})).result.tools as Array<{
      name: string;
      annotations?: { readOnlyHint?: boolean };
      inputSchema: { properties: Record<string, { enum?: string[] }> };
    }>;
    const byName = new Map(tools.map((t) => [t.name, t]));
    for (const name of ["get_context", "search_memory", "get_memory", "list_projects"]) {
      assert.equal(byName.get(name)!.annotations?.readOnlyHint, true, name);
    }
    assert.deepEqual(byName.get("save_memory")!.inputSchema.properties.kind!.enum, ["decision", "note", "code", "summary"]);

    const ctx = await mcp("ayse", "tools/call", { name: "get_context", arguments: { query: "pgvector", project: "MINDCORE" } });
    assert.equal(ctx.result.content.length, 1);
    assert.ok(!ctx.result.content[0].text.includes("usage"));
    assert.ok(ctx.result.content[0].text.startsWith("MINDCORE hafıza alıntıları"), ctx.result.content[0].text);

    const empty = await mcp("ayse", "tools/call", { name: "get_context", arguments: { query: "Kahve makinesi bozuldu" } });
    assert.equal(empty.result.content[0].text, "İlgili kayıt bulunamadı.");

    const unknown = await mcp("ayse", "tools/call", { name: "get_context", arguments: { query: "x", project: "yok-boyle" } });
    assert.equal(unknown.result.isError, true);
    assert.match(unknown.result.content[0].text, /mindcore/);

    const badKind = await mcp("ayse", "tools/call", {
      name: "save_memory",
      arguments: { kind: "message", title: "x", content: "y" },
    });
    assert.equal(badKind.result.isError, true);
  });

  test("create_project: otomatik slug, Türkçe sadeleştirme, çakışma, yetki ve OAuth belirteci", async () => {
    // Ayşe'nin tek org'u var → orgId ve slug vermeden proje açabilir ("Python openCV" → "python-opencv")
    const created = await mcp("ayse", "tools/call", {
      name: "create_project",
      arguments: { name: "Python openCV" },
    });
    assert.ok(!created.result.isError, JSON.stringify(created));
    const proj = JSON.parse(created.result.content[0].text) as { id: string; orgId: string; name: string; slug: string };
    assert.equal(proj.name, "Python openCV");
    assert.equal(proj.slug, "python-opencv");
    assert.equal(proj.orgId, ids.org);

    // Aynı slug ikinci kez → hata (isError: true, anlaşılır mesaj)
    const dup = await mcp("ayse", "tools/call", {
      name: "create_project",
      arguments: { name: "Python openCV" },
    });
    assert.equal(dup.result.isError, true);
    assert.match(dup.result.content[0].text, /python-opencv/);

    // Geçersiz otomatik slug → açıkça slug istenir
    const badSlug = await mcp("ayse", "tools/call", {
      name: "create_project",
      arguments: { name: "!!!" },
    });
    assert.equal(badSlug.result.isError, true);

    // Org üyesi olmayan Mehmet başka org'a proje açamaz
    const denied = await mcp("mehmet", "tools/call", {
      name: "create_project",
      arguments: { name: "İzinsiz", orgId: ids.org },
    });
    assert.equal(denied.result.isError, true);

    // Birden fazla org'u olan kullanıcı orgId vermeden açamaz
    const aliOrg2 = await call("ali", "POST", "/v1/orgs", { name: "İkinci Org", slug: "ikinci-org" });
    assert.equal(aliOrg2.status, 201);
    const needOrg = await mcp("ali", "tools/call", {
      name: "create_project",
      arguments: { name: "Belirsiz Proje" },
    });
    assert.equal(needOrg.result.isError, true);
    assert.match(needOrg.result.content[0].text, /orgId/);

    // OAuth belirteci (mco_) ile de Türkçe adlı proje açılabilir (Claude Code, Codex, Antigravity, Cursor)
    const client = await createOAuthClient(db, { clientId: "mcc_proje", name: "Codex", redirectUris: ["http://127.0.0.1:2/cb"] });
    const grant = await upsertOAuthGrant(db, { userId: ids.ayse!, clientId: client.clientId, scope: "mcp", resource: "http://panel.test/mcp" });
    const access = generateSecret(OAUTH_ACCESS_PREFIX);
    await insertOAuthToken(db, { tokenHash: access.hash, grantId: grant.id, kind: "access", resource: "http://panel.test/mcp", ttlMs: 60_000 });
    const oauthRes = await app.inject({
      method: "POST",
      url: "/mcp",
      headers: {
        authorization: `Bearer ${access.token}`,
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
      },
      payload: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "create_project", arguments: { name: "Görüntü İşleme Çalışması" } },
      },
    });
    assert.equal(oauthRes.statusCode, 200, oauthRes.body);
    const oauthParsed = JSON.parse(oauthRes.body).result;
    assert.ok(!oauthParsed.isError, oauthRes.body);
    assert.equal(JSON.parse(oauthParsed.content[0].text).slug, "goruntu-isleme-calismasi");
  });
});

describe("otomatik kayıt kancası (MCP capture_messages)", () => {
  test("kanca biçiminde mco_ belirteciyle yazar, çift tetiklenmeyi ve boş içeriği atlar", async () => {
    // Panelden onaylanmış bir OAuth bağlantısının erişim belirteci (akışın kendisi oauth.test.ts'de).
    const client = await createOAuthClient(db, { clientId: "mcc_kanca", name: "Claude Code", redirectUris: ["http://127.0.0.1:1/cb"] });
    const grant = await upsertOAuthGrant(db, { userId: ids.ali!, clientId: client.clientId, scope: "mcp", resource: "http://panel.test/mcp" });
    const access = generateSecret(OAUTH_ACCESS_PREFIX);
    await insertOAuthToken(db, { tokenHash: access.hash, grantId: grant.id, kind: "access", resource: "http://panel.test/mcp", ttlMs: 60_000 });

    const hook = async (role: "user" | "assistant", content: string) => {
      const res = await app.inject({
        method: "POST",
        url: "/mcp",
        headers: {
          authorization: `Bearer ${access.token}`,
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        payload: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "capture_messages", arguments: { platform: "claude-code", sessionExternalId: "cc-1", items: [{ role, content }] } },
        },
      });
      assert.equal(res.statusCode, 200, res.body);
      const result = JSON.parse(res.body).result;
      assert.ok(!result.isError, res.body);
      assert.deepEqual(result.content, [{ type: "text", text: "{}" }]);
      return result.structuredContent as { inserted: number; skipped: number };
    };
    const count = async () =>
      (await call("ali", "POST", "/v1/memories/search", { query: "kancatesti" })).body.length as number;

    assert.deepEqual(await hook("user", "kancatesti nasıl çalışır?"), { inserted: 1, skipped: 0 }); // UserPromptSubmit
    assert.deepEqual(await hook("assistant", "kancatesti yanıtı"), { inserted: 1, skipped: 0 }); // Stop
    assert.deepEqual(await hook("assistant", "kancatesti yanıtı"), { inserted: 0, skipped: 1 }); // çift Stop
    assert.deepEqual(await hook("assistant", ""), { inserted: 0, skipped: 1 });
    assert.equal(await count(), 2);
  });
});
