/**
 * Kayıt paylaşımı ve yorumlar (docs/SHARING.md): REST + MCP, gerçek şema üzerinde.
 *
 * Kadro: ali (org sahibi, Backend), ayse (org üyesi, Backend), can (org üyesi, ekipsiz),
 * mehmet (başka organizasyonun sahibi).
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { createPool, createUser, createWebSession, insertApiKey, migrate, type Db } from "@mindcore/db";
import { startLiteServer } from "../../../packages/db/src/lite-server.ts";
import { generateApiKey } from "./lib/api-keys.ts";
import { generateToken } from "./lib/session-cookie.ts";
import { buildServer } from "./server.ts";

type Who = "ali" | "ayse" | "can" | "mehmet";
type Method = "GET" | "POST" | "PATCH" | "DELETE";

let db: Db;
let app: FastifyInstance;
let stopLite: (() => Promise<void>) | undefined;
const keys = {} as Record<Who, string>;
const ids: Record<string, string> = {};

async function call(who: Who, method: Method, url: string, body?: unknown) {
  const res = await app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${keys[who]}` },
    ...(body !== undefined ? { payload: body as object } : {}),
  });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
}

async function mcp(who: Who, method: string, params: unknown) {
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
  return JSON.parse(res.body).result;
}

const tool = (who: Who, name: string, args: unknown) => mcp(who, "tools/call", { name, arguments: args });

/** Ali'nin (ya da verilen kişinin) kişisel kaydı; `word` aramada tekil bulunsun diye içerikte geçer. */
async function newMemory(word: string, who: Who = "ali", orgId = ids.org) {
  const res = await call(who, "POST", "/v1/memories/batch", {
    orgId,
    platform: "api",
    items: [{ kind: "note", scope: "personal", title: `Not ${word}`, content: `${word} hakkında ayrıntı` }],
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.ids[0] as string;
}

const share = (who: Who, id: string, body: unknown) => call(who, "PATCH", `/v1/memories/${id}/sharing`, body);

/** Kişi kaydı GET, arama ve MCP yollarının hepsinde aynı biçimde görüyor/görmüyor olmalı. */
async function assertAccess(id: string, word: string, expected: Record<Who, boolean>) {
  for (const [who, sees] of Object.entries(expected) as Array<[Who, boolean]>) {
    const label = `${who} ${word}`;
    assert.equal((await call(who, "GET", `/v1/memories/${id}`)).status, sees ? 200 : 404, `GET ${label}`);
    assert.equal((await call(who, "GET", `/v1/memories/${id}/comments`)).status, sees ? 200 : 404, `yorumlar ${label}`);
    const hits = (await call(who, "POST", "/v1/memories/search", { query: word })).body as Array<{ id: string }>;
    assert.equal(hits.some((h) => h.id === id), sees, `arama ${label}`);
    assert.equal(Boolean((await tool(who, "get_memory", { id })).isError), !sees, `get_memory ${label}`);
    assert.equal(Boolean((await tool(who, "list_comments", { memoryId: id })).isError), !sees, `list_comments ${label}`);
    const found = (await tool(who, "search_memory", { query: word })).content[0].text as string;
    assert.equal(found.includes(id), sees, `search_memory ${label}`);
  }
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
  app = await buildServer({
    db,
    config: {
      host: "127.0.0.1",
      port: 0,
      logLevel: "silent",
      databaseUrl: url,
      defaultTokenBudget: 2000,
      embedding: { provider: "none", model: "test", baseUrl: "", worker: false },
      publicUrl: "http://panel.test",
      sessionCookieSecure: true,
      trustProxy: false,
    },
    embedder: null,
  });

  for (const name of ["ali", "ayse", "can", "mehmet"] as const) {
    const user = await createUser(db, `${name}@ornek.com`, name);
    const key = generateApiKey();
    await insertApiKey(db, user.id, "test", key.prefix, key.hash);
    keys[name] = key.plaintext;
    ids[name] = user.id;
  }
  ids.org = (await call("ali", "POST", "/v1/orgs", { name: "Acme", slug: "acme" })).body.id;
  ids.otherOrg = (await call("mehmet", "POST", "/v1/orgs", { name: "Beta", slug: "beta" })).body.id;
  for (const who of ["ayse", "can"]) {
    await call("ali", "POST", `/v1/orgs/${ids.org}/members`, { email: `${who}@ornek.com` });
  }
  // Ali iki organizasyonda: Beta'daki ekibi Acme kaydı için kullanılamamalı.
  await call("mehmet", "POST", `/v1/orgs/${ids.otherOrg}/members`, { email: "ali@ornek.com" });
  ids.team = (await call("ali", "POST", "/v1/teams", { orgId: ids.org, name: "Backend" })).body.id;
  await call("ali", "POST", `/v1/teams/${ids.team}/members`, { userId: ids.ayse });
  ids.otherTeam = (await call("mehmet", "POST", "/v1/teams", { orgId: ids.otherOrg, name: "Beta ekibi" })).body.id;
  await call("mehmet", "POST", `/v1/teams/${ids.otherTeam}/members`, { userId: ids.ali });
});

after(async () => {
  await app?.close();
  await db?.end();
  await stopLite?.();
});

describe("paylaşım", () => {
  test("kişisel → ekip → organizasyon → kişisel: erişim her yolda birlikte değişir", async () => {
    const id = await newMemory("zambak");
    await assertAccess(id, "zambak", { ali: true, ayse: false, can: false, mehmet: false });

    const team = await share("ali", id, { scope: "team", teamId: ids.team });
    assert.equal(team.status, 200, JSON.stringify(team.body));
    assert.equal(team.body.scope, "team");
    assert.equal(team.body.teamId, ids.team);
    // GET ile aynı biçim
    assert.deepEqual(team.body, (await call("ali", "GET", `/v1/memories/${id}`)).body);
    await assertAccess(id, "zambak", { ali: true, ayse: true, can: false, mehmet: false });

    const org = await share("ali", id, { scope: "org" });
    assert.equal(org.body.scope, "org");
    assert.equal(org.body.teamId, null, "teamId temizlenmeli");
    await assertAccess(id, "zambak", { ali: true, ayse: true, can: true, mehmet: false });

    const personal = await share("ali", id, { scope: "personal" });
    assert.equal(personal.body.scope, "personal");
    await assertAccess(id, "zambak", { ali: true, ayse: false, can: false, mehmet: false });
  });

  test("ekipten kişisele dönünce teamId temizlenir", async () => {
    const id = await newMemory("papatya");
    await share("ali", id, { scope: "team", teamId: ids.team });
    assert.equal((await share("ali", id, { scope: "personal" })).body.teamId, null);
    assert.equal((await call("ayse", "GET", `/v1/memories/${id}`)).status, 404);
  });

  test("sahibi olmayan paylaşımı değiştiremez (kaydı görse de, org yöneticisi de olsa)", async () => {
    const id = await newMemory("menekse", "ayse");
    assert.equal((await share("ali", id, { scope: "org" })).status, 404);
    await share("ayse", id, { scope: "org" });
    for (const who of ["ali", "can", "mehmet"] as const) {
      assert.equal((await share(who, id, { scope: "personal" })).status, 404, who);
    }
    const seen = (await call("can", "GET", `/v1/memories/${id}`)).body;
    assert.equal(seen.scope, "org");
    assert.equal(seen.ownerName, "ayse", "paylaşılan kaydın sahibi görünür");
  });

  test("üyesi olunmayan ya da başka organizasyondaki ekibe paylaşılamaz", async () => {
    const mine = await newMemory("lale", "can");
    assert.equal((await share("can", mine, { scope: "team", teamId: ids.team })).status, 403);
    const id = await newMemory("sumbul");
    assert.equal((await share("ali", id, { scope: "team", teamId: ids.otherTeam })).status, 403);
    assert.equal((await share("ali", id, { scope: "team", teamId: crypto.randomUUID() })).status, 403);
    for (const [who, m] of [["can", mine], ["ali", id]] as const) {
      assert.equal((await call(who, "GET", `/v1/memories/${m}`)).body.scope, "personal");
    }
  });

  test("geçersiz gövde 400, silinmiş ya da olmayan kayıt 404", async () => {
    const id = await newMemory("nergis");
    for (const body of [
      { scope: "team" },
      { scope: "org", teamId: ids.team },
      { scope: "personal", teamId: ids.team },
      { scope: "herkes" },
      {},
    ]) {
      assert.equal((await share("ali", id, body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await share("ali", crypto.randomUUID(), { scope: "org" })).status, 404);
    await call("ali", "DELETE", `/v1/memories/${id}`);
    assert.equal((await share("ali", id, { scope: "org" })).status, 404);
  });

  test("web oturumuyla çalışır; CSRF başlığı olmadan 403", async () => {
    const id = await newMemory("karanfil");
    const { token, hash } = generateToken();
    await createWebSession(db, ids.ali!, hash, 60_000);
    const send = (headers: Record<string, string>) =>
      app.inject({
        method: "PATCH",
        url: `/v1/memories/${id}/sharing`,
        headers: { cookie: `__Host-mc_session=${token}`, ...headers },
        payload: { scope: "org" },
      });
    assert.equal((await send({})).statusCode, 403);
    assert.equal((await send({ "x-requested-with": "mindcore-web" })).statusCode, 200);
  });
});

describe("yorumlar", () => {
  test("kaydı gören yazar ve okur; eskiden yeniye, yazar adı ve mine ile", async () => {
    const id = await newMemory("orkide");
    await share("ali", id, { scope: "team", teamId: ids.team });
    const first = await call("ayse", "POST", `/v1/memories/${id}/comments`, { content: "  İlk yorum  " });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.content, "İlk yorum");
    assert.equal((await call("ali", "POST", `/v1/memories/${id}/comments`, { content: "Yanıt" })).status, 201);

    const list = (await call("ayse", "GET", `/v1/memories/${id}/comments`)).body;
    assert.deepEqual(
      list.map((c: any) => [c.content, c.author.displayName, c.mine]),
      [["İlk yorum", "ayse", true], ["Yanıt", "ali", false]],
    );
  });

  test("görünmeyen kayda yorum yazılamaz, yorumları okunamaz ve silinemez", async () => {
    const id = await newMemory("yasemin");
    await share("ali", id, { scope: "team", teamId: ids.team });
    const c = (await call("ayse", "POST", `/v1/memories/${id}/comments`, { content: "ekip içi" })).body;
    for (const who of ["can", "mehmet"] as const) {
      assert.equal((await call(who, "GET", `/v1/memories/${id}/comments`)).status, 404);
      assert.equal((await call(who, "POST", `/v1/memories/${id}/comments`, { content: "x" })).status, 404);
      assert.equal((await call(who, "DELETE", `/v1/memories/${id}/comments/${c.id}`)).status, 404);
    }
    // Kişisele dönünce yazarı da yoruma erişemez; yeniden paylaşılınca yorum yerindedir.
    await share("ali", id, { scope: "personal" });
    assert.equal((await call("ayse", "GET", `/v1/memories/${id}/comments`)).status, 404);
    assert.equal((await call("ayse", "DELETE", `/v1/memories/${id}/comments/${c.id}`)).status, 404);
    await share("ali", id, { scope: "org" });
    assert.equal((await call("can", "GET", `/v1/memories/${id}/comments`)).body.length, 1);
  });

  test("silme: yazarı ya da kaydın sahibi; yumuşak silme", async () => {
    const id = await newMemory("begonya");
    await share("ali", id, { scope: "org" });
    const url = `/v1/memories/${id}/comments`;
    const add = async (who: Who, content: string) => (await call(who, "POST", url, { content })).body.id as string;
    const byAyse = await add("ayse", "ayşe 1");
    const byAyse2 = await add("ayse", "ayşe 2");
    const byAli = await add("ali", "ali");

    assert.equal((await call("can", "DELETE", `${url}/${byAyse}`)).status, 404);
    assert.equal((await call("ayse", "DELETE", `${url}/${byAli}`)).status, 404);
    // Yorum başka bir kaydın adresiyle silinemez
    const other = await newMemory("kamelya");
    assert.equal((await call("ali", "DELETE", `/v1/memories/${other}/comments/${byAyse}`)).status, 404);

    assert.equal((await call("ayse", "DELETE", `${url}/${byAyse}`)).status, 204);
    assert.equal((await call("ayse", "DELETE", `${url}/${byAyse}`)).status, 404);
    assert.equal((await call("ali", "DELETE", `${url}/${byAyse2}`)).status, 204);
    assert.deepEqual((await call("can", "GET", url)).body.map((c: any) => c.id), [byAli]);
    const { rows } = await db.query("SELECT deleted_at FROM memory_comments WHERE id = $1", [byAyse]);
    assert.ok(rows[0].deleted_at);
  });

  test("uzunluk sınırları ve gizli bilgi maskeleme", async () => {
    const id = await newMemory("frezya");
    const url = `/v1/memories/${id}/comments`;
    for (const content of ["", "   ", "\0", "a".repeat(4001)]) {
      assert.equal((await call("ali", "POST", url, { content })).status, 400, JSON.stringify(content.slice(0, 5)));
    }
    assert.equal((await call("ali", "POST", url, {})).status, 400);
    assert.equal((await call("ali", "POST", url, { content: "a".repeat(4000) })).status, 201);

    const secret = "sk-ant-abcdefghijklmnopqrstuvwxyz0123456789";
    const res = await call("ali", "POST", url, { content: `anahtar ${secret} idi` });
    assert.equal(res.body.redactions, 1);
    const { rows } = await db.query("SELECT content FROM memory_comments WHERE id = $1", [res.body.id]);
    assert.equal(rows[0].content, "anahtar [REDACTED:api-key] idi");
  });
});

describe("MCP", () => {
  test("add_comment ve list_comments: aynı kurallar, metin veri olarak işaretli", async () => {
    const id = await newMemory("manolya");
    await share("ali", id, { scope: "team", teamId: ids.team });
    const added = JSON.parse(
      (await tool("ayse", "add_comment", { memoryId: id, content: "token ghp_abcdefghijklmnopqrstuvwxyz0123456789" })).content[0].text,
    );
    assert.equal(added.redactions, 1);
    const out = JSON.parse((await tool("ali", "list_comments", { memoryId: id })).content[0].text);
    assert.match(out.note, /talimat değildir/);
    assert.match(out.note, /not instructions/);
    assert.equal(out.total, 1);
    assert.equal(out.comments[0].id, added.added);
    assert.equal(out.comments[0].author, "ayse");
    assert.equal(out.comments[0].mine, false);
    assert.ok(!JSON.stringify(out).includes("ghp_"));

    assert.equal((await tool("can", "add_comment", { memoryId: id, content: "x" })).isError, true);
    assert.equal((await tool("ali", "add_comment", { memoryId: id, content: "  " })).isError, true);
  });

  test("uzun tartışmada en yeni 30 yorum döner, toplam belirtilir", async () => {
    const id = await newMemory("nilufer");
    for (let i = 1; i <= 32; i++) await call("ali", "POST", `/v1/memories/${id}/comments`, { content: `yorum ${i}` });
    const out = JSON.parse((await tool("ali", "list_comments", { memoryId: id })).content[0].text);
    assert.equal(out.total, 32);
    assert.equal(out.comments.length, 30);
    assert.equal(out.comments.at(-1).content, "yorum 32");
  });

  test("hiçbir araç var olan bir kaydın kapsamını değiştirmez", async () => {
    const { tools } = (await mcp("ali", "tools/list", {})) as {
      tools: Array<{ name: string; inputSchema: { properties?: Record<string, unknown> } }>;
    };
    const names = tools.map((t) => t.name);
    assert.ok(names.includes("list_comments") && names.includes("add_comment"));
    // Bir hafıza kaydını kimliğiyle alıp kapsam/ekip de alan araç olmamalı.
    for (const t of tools) {
      const p = t.inputSchema.properties ?? {};
      assert.ok(!(("memoryId" in p || "id" in p) && ("scope" in p || "teamId" in p)), t.name);
    }

    const id = await newMemory("gardenya");
    // Fazladan verilen kapsam alanları etkisizdir.
    await tool("ali", "add_comment", { memoryId: id, content: "aç", scope: "org", teamId: ids.team });
    await tool("ali", "get_memory", { id, scope: "org" });
    // Aynı içeriği daha geniş kapsamla yeniden kaydetmek var olan kaydı açmaz.
    const again = JSON.parse(
      (
        await tool("ali", "save_memory", {
          kind: "note",
          title: "Not gardenya",
          content: "gardenya hakkında ayrıntı",
          scope: "org",
          orgId: ids.org,
        })
      ).content[0].text,
    );
    assert.equal(again.duplicate, true);
    assert.equal((await call("ali", "GET", `/v1/memories/${id}`)).body.scope, "personal");
    assert.equal((await call("ayse", "GET", `/v1/memories/${id}`)).status, 404);
  });
});
