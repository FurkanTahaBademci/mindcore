/**
 * Yönetim paneli "Bağlantılar": kimin hangi uygulamayı bağladığı (OAuth izinleri), eski API anahtarları,
 * sayılar, bağlantıyı kesme ve son kullanım zamanının seyrek yazılması.
 *
 * TEST_DATABASE_URL verilirse o veritabanı kullanılır (boş olmalı); yoksa PGlite.
 */
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  createPool,
  createUser,
  createWebSession,
  insertApiKey,
  migrate,
  upsertCimdOAuthClient,
  upsertOAuthGrant,
  type Db,
} from "@mindcore/db";
import { startLiteServer } from "../../../packages/db/src/lite-server.ts";
import { generateApiKey } from "./lib/api-keys.ts";
import { generateToken, sessionCookieName } from "./lib/session-cookie.ts";
import { createPersonalOrg } from "./modules/identity/service.ts";
import { buildServer } from "./server.ts";

const PUBLIC = "https://panel.test";
const RESOURCE = `${PUBLIC}/mcp`;
let db: Db;
let app: FastifyInstance;
let stopLite: (() => Promise<void>) | undefined;
const users: Record<string, { id: string; cookie: string; apiKey: string }> = {};

async function addUser(name: string, isAdmin = false) {
  const user = await createUser(db, `${name}@ornek.com`, name, { isAdmin });
  await createPersonalOrg(db, user);
  const session = generateToken();
  await createWebSession(db, user.id, session.hash, 60 * 60 * 1000);
  const key = generateApiKey();
  await insertApiKey(db, user.id, `${name}-anahtar`, key.prefix, key.hash);
  users[name] = { id: user.id, cookie: session.token, apiKey: key.plaintext };
}

interface Opts {
  cookie?: string;
  bearer?: string;
  body?: unknown;
  form?: Record<string, string>;
  headers?: Record<string, string>;
}

async function call(method: "GET" | "POST" | "DELETE", url: string, opts: Opts = {}) {
  const headers: Record<string, string> = { ...opts.headers };
  if (opts.cookie) {
    headers.cookie = `${sessionCookieName(true)}=${opts.cookie}`;
    headers["x-requested-with"] = "mindcore-web";
  }
  if (opts.bearer) headers.authorization = `Bearer ${opts.bearer}`;
  let payload: string | object | undefined;
  if (opts.form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    payload = new URLSearchParams(opts.form).toString();
  } else if (opts.body !== undefined) payload = opts.body as object;
  const res = await app.inject({ method, url, headers, remoteAddress: "10.0.0.1", payload });
  let body: any;
  try {
    body = res.body ? JSON.parse(res.body) : undefined;
  } catch {
    body = res.body;
  }
  return { status: res.statusCode, body };
}

/** Dinamik kayıt → onay → kod → belirteç. */
async function connect(user: string, clientName: string, redirectUri = "http://127.0.0.1:33418/callback") {
  const reg = await call("POST", "/oauth/register", {
    body: { client_name: clientName, redirect_uris: [redirectUri], token_endpoint_auth_method: "none" },
  });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  const clientId = reg.body.client_id as string;
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const auth = await app.inject({
    method: "GET",
    url: `/oauth/authorize?${new URLSearchParams({
      response_type: "code",
      code_challenge_method: "S256",
      scope: "mcp",
      resource: RESOURCE,
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: challenge,
    })}`,
  });
  assert.equal(auth.statusCode, 302, auth.body);
  const requestId = String(auth.headers.location).split("/connect/")[1]!;
  const cookie = users[user]!.cookie;
  assert.equal((await call("GET", `/v1/oauth/requests/${requestId}`, { cookie })).status, 200);
  const approve = await call("POST", `/v1/oauth/requests/${requestId}/approve`, { cookie });
  assert.equal(approve.status, 200, JSON.stringify(approve.body));
  const code = new URL(approve.body.redirectUrl).searchParams.get("code")!;
  const tok = await call("POST", "/oauth/token", {
    form: {
      grant_type: "authorization_code",
      code,
      code_verifier: verifier,
      client_id: clientId,
      redirect_uri: redirectUri,
      resource: RESOURCE,
    },
  });
  assert.equal(tok.status, 200, JSON.stringify(tok.body));
  return { clientId, access: tok.body.access_token as string, refresh: tok.body.refresh_token as string };
}

const mcpPing = (token: string) =>
  call("POST", "/mcp", {
    bearer: token,
    headers: { accept: "application/json, text/event-stream", "content-type": "application/json" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
  });

const admin = () => users.yonetici!.cookie;

before(async () => {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    // Diğer test dosyalarıyla çakışmayan aralık (oauth 40000–45000, antigravity 45000–49000, signup 36000–39000).
    const lite = await startLiteServer({ port: 30000 + Math.floor(Math.random() * 3000) });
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
      publicUrl: PUBLIC,
      sessionCookieSecure: true,
      trustProxy: false,
    },
    embedder: null,
  });
  await addUser("yonetici", true);
  await addUser("ayse");
  await addUser("ali");
});

after(async () => {
  await app?.close();
  await db?.end();
  await stopLite?.();
});

describe("yönetim: bağlantılar", () => {
  let ayseCursor: Awaited<ReturnType<typeof connect>>;

  test("sayılar ve kullanıcı başına bağlantı sayısı", async () => {
    ayseCursor = await connect("ayse", "Cursor");
    await connect("ayse", "Claude Code");
    await connect("ali", "Şüpheli Araç", "https://kotu.example/callback");

    const stats = await call("GET", "/v1/admin/stats", { cookie: admin() });
    assert.equal(stats.status, 200);
    assert.equal(stats.body.oauthGrants, 3);
    assert.equal(stats.body.connectedUsers, 2);

    const list = await call("GET", "/v1/admin/users", { cookie: admin() });
    assert.equal(list.status, 200);
    const byEmail = Object.fromEntries(list.body.users.map((u: any) => [u.email, u]));
    assert.equal(byEmail["ayse@ornek.com"].oauthGrantCount, 2);
    assert.equal(byEmail["ali@ornek.com"].oauthGrantCount, 1);
    assert.equal(byEmail["yonetici@ornek.com"].oauthGrantCount, 0);
    assert.equal(byEmail["ayse@ornek.com"].legacyApiKeyCount, 1);
    // Belirteç kullanımı (izin verirken değil, /mcp'de) son görülmeyi besler; web oturumu da sayılır.
    assert.ok("lastSeenAt" in byEmail["ayse@ornek.com"]);
  });

  test("liste: kullanıcı başına istemci adı, filtreler, gizli değer yok", async () => {
    const res = await call("GET", "/v1/admin/connections", { cookie: admin() });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.connections.length, 3);
    assert.equal(res.body.nextCursor, null);
    const pairs = res.body.connections.map((c: any) => `${c.user.email}:${c.client.name}`).sort();
    assert.deepEqual(pairs, ["ali@ornek.com:Şüpheli Araç", "ayse@ornek.com:Claude Code", "ayse@ornek.com:Cursor"]);
    const suspicious = res.body.connections.find((c: any) => c.client.name === "Şüpheli Araç");
    assert.equal(suspicious.client.verified, false);
    assert.equal(suspicious.client.redirectHost, "kotu.example");
    assert.ok(suspicious.refreshExpiresAt);
    assert.equal(suspicious.scope, "mcp");

    // Eski API anahtarları ayrı dizide; özet ya da düz metin yok.
    assert.equal(res.body.apiKeys.length, 3);
    const ayseKey = res.body.apiKeys.find((k: any) => k.user.email === "ayse@ornek.com");
    assert.equal(ayseKey.name, "ayse-anahtar");
    assert.ok(ayseKey.keyPrefix);
    const raw = JSON.stringify(res.body);
    for (const u of Object.values(users)) assert.ok(!raw.includes(u.apiKey));
    assert.ok(!raw.includes(ayseCursor.access) && !raw.includes(ayseCursor.refresh));
    assert.ok(!/hash/i.test(raw));

    const byUser = await call("GET", `/v1/admin/connections?userId=${users.ali!.id}`, { cookie: admin() });
    assert.deepEqual(byUser.body.connections.map((c: any) => c.client.name), ["Şüpheli Araç"]);
    assert.deepEqual(byUser.body.apiKeys.map((k: any) => k.user.email), ["ali@ornek.com"]);

    const byClient = await call("GET", "/v1/admin/connections?clientQuery=curs", { cookie: admin() });
    assert.deepEqual(byClient.body.connections.map((c: any) => c.user.email), ["ayse@ornek.com"]);

    const bad = await call("GET", "/v1/admin/connections?userId=yok", { cookie: admin() });
    assert.equal(bad.status, 400);
    const badCursor = await call("GET", "/v1/admin/connections?cursor=bozuk", { cookie: admin() });
    assert.equal(badCursor.status, 400);
  });

  test("CIMD istemcisi doğrulanmış görünür", async () => {
    const clientId = "https://antigravity.example/oauth/client-metadata.json";
    await upsertCimdOAuthClient(db, { clientId, name: "Antigravity", redirectUris: ["http://127.0.0.1:5000/cb"] });
    const g = await upsertOAuthGrant(db, { userId: users.ali!.id, clientId, scope: "mcp", resource: RESOURCE });
    const res = await call("GET", "/v1/admin/connections?clientQuery=antigravity", { cookie: admin() });
    assert.equal(res.body.connections.length, 1);
    assert.equal(res.body.connections[0].client.verified, true);
    assert.equal(res.body.connections[0].refreshExpiresAt, null);
    await call("DELETE", `/v1/admin/connections/${g.id}`, { cookie: admin() });
  });

  test("sayfalama: imleçle sonraki sayfa", async () => {
    // 101 izin: 100'lük sayfa + 1.
    const clientId = "https://cok.example/client.json";
    await upsertCimdOAuthClient(db, { clientId, name: "Toplu", redirectUris: ["http://127.0.0.1:5000/cb"] });
    const ids: string[] = [];
    for (let i = 0; i < 101; i++) {
      const u = await createUser(db, `toplu${i}@ornek.com`, `Toplu ${i}`);
      ids.push((await upsertOAuthGrant(db, { userId: u.id, clientId, scope: "mcp", resource: RESOURCE })).id);
    }
    const first = await call("GET", "/v1/admin/connections?clientQuery=Toplu", { cookie: admin() });
    assert.equal(first.body.connections.length, 100);
    assert.ok(first.body.nextCursor);
    const second = await call(
      "GET",
      `/v1/admin/connections?clientQuery=Toplu&cursor=${encodeURIComponent(first.body.nextCursor)}`,
      { cookie: admin() },
    );
    assert.equal(second.status, 200, JSON.stringify(second.body));
    assert.equal(second.body.connections.length, 1);
    assert.equal(second.body.nextCursor, null);
    assert.deepEqual(second.body.apiKeys, []);
    const seen = new Set([...first.body.connections, ...second.body.connections].map((c: any) => c.grantId));
    assert.equal(seen.size, 101);
    await db.query("UPDATE oauth_grants SET revoked_at = now() WHERE id = ANY($1::uuid[])", [ids]);
  });

  test("yetki: admin olmayan 403, API anahtarı ve mco_ belirteci kullanılamaz", async () => {
    for (const [method, url] of [
      ["GET", "/v1/admin/connections"],
      ["DELETE", `/v1/admin/connections/${randomUuid()}`],
    ] as const) {
      const nonAdmin = await call(method, url, { cookie: users.ayse!.cookie });
      assert.equal(nonAdmin.status, 403);
      assert.equal(nonAdmin.body.error, "forbidden");
      const key = await call(method, url, { bearer: users.yonetici!.apiKey });
      assert.equal(key.status, 403);
      assert.equal(key.body.error, "session_required");
      const mco = await call(method, url, { bearer: ayseCursor.access });
      assert.equal(mco.status, 401);
    }
  });

  test("bağlantıyı kesme: belirteç /mcp'de çalışmaz, yenileme reddedilir", async () => {
    assert.equal((await mcpPing(ayseCursor.access)).status, 200);
    const list = await call("GET", `/v1/admin/connections?userId=${users.ayse!.id}&clientQuery=Cursor`, { cookie: admin() });
    const grantId = list.body.connections[0].grantId as string;

    const res = await call("DELETE", `/v1/admin/connections/${grantId}`, { cookie: admin() });
    assert.equal(res.status, 204);
    assert.equal((await mcpPing(ayseCursor.access)).status, 401);
    const refreshed = await call("POST", "/oauth/token", {
      form: { grant_type: "refresh_token", refresh_token: ayseCursor.refresh, client_id: ayseCursor.clientId },
    });
    assert.equal(refreshed.status, 400);

    const again = await call("DELETE", `/v1/admin/connections/${grantId}`, { cookie: admin() });
    assert.equal(again.status, 404);
    const after = await call("GET", `/v1/admin/connections?userId=${users.ayse!.id}`, { cookie: admin() });
    assert.deepEqual(after.body.connections.map((c: any) => c.client.name), ["Claude Code"]);
    const stats = await call("GET", "/v1/admin/stats", { cookie: admin() });
    assert.equal(stats.body.oauthGrants, 2);
  });

  test("son kullanım zamanı seyrek yazılır (her istekte değil)", async () => {
    const c = await connect("ali", "Zamanlayıcı");
    const grantOf = async () =>
      (await db.query("SELECT id, last_used_at FROM oauth_grants WHERE client_id = $1", [c.clientId])).rows[0];
    assert.equal((await grantOf()).last_used_at, null);

    assert.equal((await mcpPing(c.access)).status, 200);
    const first = (await grantOf()).last_used_at as Date;
    assert.ok(first);

    // Az önce yazıldı: yeni istek değiştirmez.
    const recent = new Date(Date.now() - 10_000);
    await db.query("UPDATE oauth_grants SET last_used_at = $2 WHERE client_id = $1", [c.clientId, recent]);
    assert.equal((await mcpPing(c.access)).status, 200);
    assert.equal(((await grantOf()).last_used_at as Date).getTime(), recent.getTime());

    // Eskimişse güncellenir ve listede görünür.
    const old = new Date(Date.now() - 60 * 60 * 1000);
    await db.query("UPDATE oauth_grants SET last_used_at = $2 WHERE client_id = $1", [c.clientId, old]);
    assert.equal((await mcpPing(c.access)).status, 200);
    const updated = (await grantOf()).last_used_at as Date;
    assert.ok(updated.getTime() > old.getTime() + 30 * 60 * 1000);

    const list = await call("GET", "/v1/admin/connections?clientQuery=Zamanlay", { cookie: admin() });
    assert.equal(new Date(list.body.connections[0].lastUsedAt).getTime(), updated.getTime());
    const usersRes = await call("GET", "/v1/admin/users", { cookie: admin() });
    const ali = usersRes.body.users.find((u: any) => u.email === "ali@ornek.com");
    assert.ok(new Date(ali.lastSeenAt).getTime() >= updated.getTime());
  });
});

function randomUuid() {
  return "00000000-0000-4000-8000-000000000000";
}
